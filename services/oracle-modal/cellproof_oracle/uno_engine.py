"""Resident LibreOffice UNO (pyuno) engine.

A single ``soffice`` daemon is started per process with an isolated user
profile.  Each batch opens the workbook once, snapshots the input cells, then
replays every case against that document and closes it without saving.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .errors import excel_error_from_code
from .models import (
    boolean_value,
    empty_value,
    error_value,
    number_value,
    string_value,
)
from .refs import InvalidCellRef, is_range, split_cell_ref, split_coord

#: ``VALUE | DATETIME | STRING | FORMULA`` from ``com.sun.star.sheet.CellFlags``.
CELL_FLAGS_CLEAR = 1 | 2 | 4 | 16

LOGICAL_NUMBER_FORMAT_BIT = 1024


def _import_uno():
    """Import pyuno, adding Debian's dist-packages when Modal's Python needs it."""
    try:
        import uno  # type: ignore

        return uno
    except Exception:  # noqa: BLE001 - ImportError and ABI errors
        pass
    for path in ("/usr/lib/python3/dist-packages", "/usr/lib/libreoffice/program"):
        if path not in os.sys.path:
            os.sys.path.append(path)
    try:
        import uno  # type: ignore

        return uno
    except Exception:  # noqa: BLE001
        return None


uno = _import_uno()


class UnoUnavailable(RuntimeError):
    """pyuno could not be imported or the daemon could not be reached."""


class UnoTimeout(RuntimeError):
    """A UNO call exceeded its timeout and the daemon was recycled."""


def _locale_env() -> Dict[str, str]:
    env = dict(os.environ)
    env["LC_ALL"] = "C.UTF-8"
    env["LANG"] = "C.UTF-8"
    return env


def _free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def detect_libreoffice_version() -> str:
    """Return e.g. ``"LibreOffice 24.2.7.2"`` from ``soffice --version``."""
    try:
        completed = subprocess.run(
            ["soffice", "--version"],
            env=_locale_env(),
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        text = (completed.stdout or completed.stderr or "").strip()
        match = re.search(r"LibreOffice\s+([0-9][0-9A-Za-z.\-]*)", text)
        if match:
            return f"LibreOffice {match.group(1)}"
        first_line = text.splitlines()[0] if text else ""
        return first_line or "LibreOffice (unknown)"
    except Exception:  # noqa: BLE001
        return "LibreOffice (unknown)"


class UnoDaemon:
    """A ``soffice`` process listening on a private URP socket."""

    def __init__(self) -> None:
        self.port = _free_port()
        self.profile_dir = tempfile.mkdtemp(prefix="lo_profile_")
        self.process: Optional[subprocess.Popen] = None

    @property
    def url(self) -> str:
        return (
            f"uno:socket,host=127.0.0.1,port={self.port};urp;"
            "StarOffice.ComponentContext"
        )

    def start(self) -> None:
        command = [
            "soffice",
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            f"--accept=socket,host=127.0.0.1,port={self.port};urp;StarOffice.ComponentContext",
            f"-env:UserInstallation={Path(self.profile_dir).as_uri()}",
        ]
        self.process = subprocess.Popen(
            command,
            env=_locale_env(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )

    def stop(self) -> None:
        process = self.process
        self.process = None
        if process is not None and process.poll() is None:
            try:
                os.killpg(os.getpgid(process.pid), signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                pass
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(os.getpgid(process.pid), signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
        shutil.rmtree(self.profile_dir, ignore_errors=True)


def _is_logical(doc: Any, cell: Any) -> bool:
    try:
        number_formats = doc.getNumberFormats()
        number_format = number_formats.getByKey(cell.NumberFormat)
        return bool(int(number_format.Type) & LOGICAL_NUMBER_FORMAT_BIT)
    except Exception:  # noqa: BLE001
        return False


def read_cell_value(cell: Any, doc: Any) -> dict:
    """Convert a UNO cell to a frozen ``CellValue`` dict."""
    try:
        error_code = int(cell.getError())
    except Exception:  # noqa: BLE001
        error_code = 0
    formula_result_type = int(getattr(cell, "FormulaResultType2", 0) or 0)

    if error_code != 0 or formula_result_type == 4:
        try:
            fallback = cell.getString()
        except Exception:  # noqa: BLE001
            fallback = None
        return error_value(excel_error_from_code(error_code, fallback))

    try:
        cell_type = cell.getType().value
    except Exception:  # noqa: BLE001
        return empty_value()

    if cell_type == "EMPTY":
        return empty_value()

    if cell_type == "FORMULA":
        if formula_result_type == 2:
            return string_value(cell.getString())
        if formula_result_type == 1:
            if _is_logical(doc, cell):
                return boolean_value(bool(cell.getValue()))
            return number_value(float(cell.getValue()))
        # Unknown formula result type: fall back to the string representation.
        return string_value(cell.getString())

    if cell_type == "TEXT":
        return string_value(cell.getString())

    if cell_type in ("VALUE", "DATETIME"):
        if _is_logical(doc, cell):
            return boolean_value(bool(cell.getValue()))
        return number_value(float(cell.getValue()))

    return empty_value()


def _property_value(name: str, value: Any) -> Any:
    prop = uno.createUnoStruct("com.sun.star.beans.PropertyValue")
    prop.Name = name
    prop.Value = value
    return prop


def _cell_for_ref(doc: Any, ref: str) -> Any:
    sheet, coord = split_cell_ref(ref)
    if is_range(coord):
        coord = coord.split(":", 1)[0]
    col, row = split_coord(coord)
    sheet_obj = doc.Sheets.getByName(sheet)
    return sheet_obj.getCellByPosition(col - 1, row - 1)


def _snapshot_cell(cell: Any) -> Tuple[str, Any]:
    cell_type = cell.getType().value
    if cell_type == "FORMULA":
        return "formula", cell.getFormula()
    if cell_type == "VALUE":
        return "value", float(cell.getValue())
    if cell_type == "TEXT":
        return "text", cell.getString()
    return "empty", None


def _restore_cell(cell: Any, snapshot: Tuple[str, Any]) -> None:
    kind, value = snapshot
    if kind == "formula":
        formula = str(value)
        cell.setFormula(formula if formula.startswith("=") else f"={formula}")
    elif kind == "value":
        cell.setValue(float(value))
    elif kind == "text":
        cell.setString(str(value))
    else:
        cell.clearContents(CELL_FLAGS_CLEAR)


_ERROR_INPUT_FORMULAS = {
    "#N/A": "=NA()",
    "#DIV/0!": "=1/0",
    "#VALUE!": '=1+"x"',
    "#REF!": "=#REF!",
    "#NAME?": "=NOSUCHNAME()",
    "#NUM!": "=10^1000",
    "#NULL!": "=1+",
}


def _write_cell(cell: Any, value: Dict[str, Any]) -> None:
    kind = value.get("kind")
    if kind == "number":
        cell.setValue(float(value["value"]))
    elif kind == "string":
        cell.setString(str(value.get("value", "")))
    elif kind == "boolean":
        cell.setFormula("=TRUE()" if value.get("value") else "=FALSE()")
    elif kind == "empty":
        cell.clearContents(CELL_FLAGS_CLEAR)
    elif kind == "error":
        code = str(value.get("code", "#VALUE!"))
        cell.setFormula(_ERROR_INPUT_FORMULAS.get(code, '=1+"x"'))
    else:
        cell.clearContents(CELL_FLAGS_CLEAR)


class UnoEngine:
    """Owns the resident daemon and serializes all UNO work on one thread."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._executor: Optional[ThreadPoolExecutor] = None
        self._daemon: Optional[UnoDaemon] = None
        self._desktop: Any = None
        self._ready = False

    # -- lifecycle ---------------------------------------------------------

    def is_ready(self) -> bool:
        return self._ready

    def start(self) -> bool:
        with self._lock:
            return self._start_locked()

    def _start_locked(self) -> bool:
        if self._ready:
            return True
        if uno is None:
            return False
        self._daemon = UnoDaemon()
        self._daemon.start()
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="cellproof-uno"
        )
        try:
            self._call(self._connect, timeout=60)
            self._ready = True
            return True
        except Exception:  # noqa: BLE001
            self._shutdown_locked()
            return False

    def _connect(self) -> None:
        assert self._daemon is not None
        context = uno.getComponentContext()
        resolver = context.ServiceManager.createInstanceWithContext(
            "com.sun.star.bridge.UnoUrlResolver", context
        )
        last_error: Optional[Exception] = None
        for _ in range(240):  # up to ~60s
            try:
                local_context = resolver.resolve(self._daemon.url)
                desktop = local_context.ServiceManager.createInstanceWithContext(
                    "com.sun.star.frame.Desktop", local_context
                )
                self._desktop = desktop
                return
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                time.sleep(0.25)
        raise UnoUnavailable(f"Could not connect to the LibreOffice daemon: {last_error}")

    def stop(self) -> None:
        with self._lock:
            self._shutdown_locked()

    def _shutdown_locked(self) -> None:
        self._ready = False
        self._desktop = None
        if self._daemon is not None:
            self._daemon.stop()
            self._daemon = None
        if self._executor is not None:
            executor = self._executor
            self._executor = None
            executor.shutdown(wait=True, cancel_futures=True)

    def _break_locked(self) -> None:
        """Recycle the daemon after a hung UNO call."""
        self._ready = False
        self._desktop = None
        if self._daemon is not None:
            self._daemon.stop()
            self._daemon = None
        if self._executor is not None:
            executor = self._executor
            self._executor = None
            executor.shutdown(wait=False, cancel_futures=True)

    def _call(self, func, timeout: Optional[float] = None):
        executor = self._executor
        if executor is None:
            raise UnoUnavailable("LibreOffice UNO engine is not running")
        future = executor.submit(func)
        try:
            return future.result(timeout=timeout)
        except FuturesTimeout as exc:
            self._break_locked()
            raise UnoTimeout(f"LibreOffice UNO call timed out after {timeout}s") from exc

    # -- evaluation --------------------------------------------------------

    def evaluate_batch(
        self,
        workbook_path: Path,
        input_mapping: Dict[str, str],
        output_refs: Dict[str, str],
        cases: Sequence[Dict[str, Any]],
        intermediate_refs: Optional[Sequence[str]] = None,
        capture_intermediates_for_case_ids: Optional[Sequence[str]] = None,
        case_timeout: float = 20.0,
        document_timeout: float = 60.0,
    ) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Dict[str, dict]]]]:
        with self._lock:
            if not self._ready:
                if not self._start_locked():
                    raise UnoUnavailable("LibreOffice UNO engine is not available")
            return self._evaluate_locked(
                workbook_path,
                input_mapping,
                output_refs,
                cases,
                intermediate_refs or [],
                set(capture_intermediates_for_case_ids or []),
                case_timeout,
                document_timeout,
            )

    def _evaluate_locked(
        self,
        workbook_path: Path,
        input_mapping: Dict[str, str],
        output_refs: Dict[str, str],
        cases: Sequence[Dict[str, Any]],
        intermediate_refs: Sequence[str],
        capture_case_ids: set,
        case_timeout: float,
        document_timeout: float,
    ) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Dict[str, dict]]]]:
        desktop = self._desktop
        if desktop is None:
            raise UnoUnavailable("LibreOffice UNO desktop is not connected")

        url = _system_path_to_url(workbook_path)
        doc = self._call(
            lambda: desktop.loadComponentFromURL(
                url, "_blank", 0, (_property_value("Hidden", True),)
            ),
            timeout=document_timeout,
        )
        if doc is None:
            raise RuntimeError(f"LibreOffice could not open {workbook_path.name}")

        input_refs = list(dict.fromkeys(input_mapping.values()))
        results: List[Dict[str, Any]] = []
        intermediates: Dict[str, Dict[str, dict]] = {}

        try:
            self._call(lambda: doc.enableAutomaticCalculation(False), timeout=case_timeout)
            snapshots: Dict[str, Tuple[str, Any]] = {}
            for ref in input_refs:
                snapshots[ref] = self._call(
                    lambda ref=ref: _snapshot_cell(_cell_for_ref(doc, ref)),
                    timeout=case_timeout,
                )

            for case in cases:
                case_id = str(case.get("caseId", ""))
                try:
                    self._call(
                        lambda case=case: self._apply_case(doc, case, input_mapping, snapshots),
                        timeout=case_timeout,
                    )
                    outputs = self._call(
                        lambda: {
                            output_id: read_cell_value(_cell_for_ref(doc, ref), doc)
                            for output_id, ref in output_refs.items()
                        },
                        timeout=case_timeout,
                    )
                    if case_id in capture_case_ids and intermediate_refs:
                        intermediates[case_id] = self._call(
                            lambda: {
                                ref: read_cell_value(_cell_for_ref(doc, ref), doc)
                                for ref in intermediate_refs
                            },
                            timeout=case_timeout,
                        )
                    results.append({"caseId": case_id, "outputs": outputs})
                except UnoTimeout:
                    raise
                except Exception as exc:  # noqa: BLE001
                    results.append(
                        {
                            "caseId": case_id,
                            "outputs": {},
                            "error": f"{type(exc).__name__}: {exc}",
                        }
                    )
        finally:
            try:
                self._call(lambda: doc.close(True), timeout=10)
            except Exception:  # noqa: BLE001
                pass

        return results, intermediates or None

    @staticmethod
    def _apply_case(
        doc: Any,
        case: Dict[str, Any],
        input_mapping: Dict[str, str],
        snapshots: Dict[str, Tuple[str, Any]],
    ) -> None:
        # Restore the original workbook inputs, then apply this case's overrides.
        for ref, snapshot in snapshots.items():
            _restore_cell(_cell_for_ref(doc, ref), snapshot)
        for input_id, value in (case.get("inputs") or {}).items():
            ref = input_mapping.get(input_id)
            if ref:
                _write_cell(_cell_for_ref(doc, ref), value)
        doc.calculateAll()


def _system_path_to_url(path: Path) -> str:
    # ``uno.systemPathToFileUrl`` is the canonical helper; fall back to pathlib.
    try:
        return uno.systemPathToFileUrl(str(path))
    except Exception:  # noqa: BLE001
        return path.resolve().as_uri()


__all__ = [
    "UnoDaemon",
    "UnoEngine",
    "UnoTimeout",
    "UnoUnavailable",
    "detect_libreoffice_version",
    "read_cell_value",
    "uno",
]
