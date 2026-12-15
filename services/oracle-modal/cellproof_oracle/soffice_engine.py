"""Fallback engine: one ``soffice --headless --convert-to xlsx`` per case.

``openpyxl`` writes the case inputs into a fresh copy of the cached workbook and
LibreOffice recalculates it on load (``fullCalcOnLoad``).  Results are read back
with ``openpyxl(data_only=True)``.
"""

from __future__ import annotations

import datetime as _dt
import os
import shutil
import signal
import subprocess
import tempfile
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import openpyxl

from .errors import excel_error_from_string
from .models import (
    boolean_value,
    empty_value,
    error_value,
    number_value,
    string_value,
)
from .refs import is_range, split_cell_ref, split_coord

EXCEL_EPOCH = _dt.datetime(1899, 12, 30)

_ERROR_INPUT_FORMULAS = {
    "#N/A": "=NA()",
    "#DIV/0!": "=1/0",
    "#VALUE!": '=1+"x"',
    "#REF!": "=#REF!",
    "#NAME?": "=NOSUCHNAME()",
    "#NUM!": "=10^1000",
    "#NULL!": "=1+",
}


class SofficeUnavailable(RuntimeError):
    pass


def _locale_env() -> Dict[str, str]:
    env = dict(os.environ)
    env["LC_ALL"] = "C.UTF-8"
    env["LANG"] = "C.UTF-8"
    return env


def _excel_serial(value: Any) -> float:
    if isinstance(value, _dt.datetime):
        delta = value - EXCEL_EPOCH
        return delta.days + delta.seconds / 86400 + delta.microseconds / 86_400_000_000
    if isinstance(value, _dt.date):
        return float((_dt.datetime(value.year, value.month, value.day) - EXCEL_EPOCH).days)
    if isinstance(value, _dt.time):
        return (value.hour * 3600 + value.minute * 60 + value.second + value.microsecond / 1e6) / 86400
    if isinstance(value, _dt.timedelta):
        return value.total_seconds() / 86400
    return float(value)


def cell_value_from_openpyxl(cell: Any) -> dict:
    value = cell.value
    if value is None:
        # LibreOffice serializes a formula result of "" as an empty ``t="str"``.
        if getattr(cell, "data_type", None) == "str":
            return string_value("")
        return empty_value()
    if isinstance(value, bool):
        return boolean_value(value)
    if isinstance(value, (int, float, Decimal)):
        return number_value(float(value))
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time, _dt.timedelta)):
        return number_value(_excel_serial(value))
    if isinstance(value, str):
        mapped = excel_error_from_string(value)
        if mapped:
            return error_value(mapped)
        return string_value(value)
    return string_value(str(value))


def _set_input_cell(cell: Any, value: Dict[str, Any]) -> None:
    kind = value.get("kind")
    if kind == "number":
        cell.value = float(value["value"])
    elif kind == "string":
        cell.value = str(value.get("value", ""))
    elif kind == "boolean":
        cell.value = bool(value.get("value"))
    elif kind == "empty":
        cell.value = None
    elif kind == "error":
        code = str(value.get("code", "#VALUE!"))
        cell.value = _ERROR_INPUT_FORMULAS.get(code, '=1+"x"')
    else:
        cell.value = None


def _read_ref(workbook: openpyxl.Workbook, ref: str) -> dict:
    sheet, coord = split_cell_ref(ref)
    if is_range(coord):
        coord = coord.split(":", 1)[0]
    if sheet not in workbook.sheetnames:
        raise KeyError(f"Sheet {sheet!r} not found in evaluated workbook")
    ws = workbook[sheet]
    col, row = split_coord(coord)
    return cell_value_from_openpyxl(ws.cell(row=row, column=col))


def _run_soffice(command: Sequence[str], timeout: float) -> subprocess.CompletedProcess:
    process = subprocess.Popen(
        list(command),
        env=_locale_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        stdout, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        stdout, stderr = process.communicate()
        raise TimeoutError(f"soffice conversion timed out after {timeout}s")
    return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)


def _convert(input_path: Path, out_dir: Path, timeout: float) -> Path:
    profile_dir = tempfile.mkdtemp(prefix="lo_profile_convert_")
    try:
        command = [
            "soffice",
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            f"-env:UserInstallation={Path(profile_dir).as_uri()}",
            "--convert-to",
            "xlsx",
            "--outdir",
            str(out_dir),
            str(input_path),
        ]
        completed = _run_soffice(command, timeout=timeout)
        output_path = out_dir / input_path.name
        if not output_path.is_file():
            raise RuntimeError(
                "soffice conversion produced no output: "
                f"{(completed.stdout or '').strip()} {(completed.stderr or '').strip()}"
            )
        return output_path
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)


def _evaluate_case(
    workbook_path: Path,
    case_index: int,
    input_mapping: Dict[str, str],
    output_refs: Dict[str, str],
    case: Dict[str, Any],
    intermediate_refs: Optional[Sequence[str]],
    timeout: float,
) -> Tuple[Dict[str, dict], Optional[Dict[str, dict]]]:
    workbook = openpyxl.load_workbook(workbook_path, data_only=False, keep_links=True)

    for input_id, value in (case.get("inputs") or {}).items():
        ref = input_mapping.get(input_id)
        if not ref:
            continue
        sheet, coord = split_cell_ref(ref)
        if is_range(coord):
            coord = coord.split(":", 1)[0]
        if sheet not in workbook.sheetnames:
            raise KeyError(f"Input sheet {sheet!r} not found")
        ws = workbook[sheet]
        col, row = split_coord(coord)
        _set_input_cell(ws.cell(row=row, column=col), value)

    try:
        workbook.calculation.fullCalcOnLoad = True
        workbook.calculation.calcMode = "auto"
    except Exception:  # noqa: BLE001 - older workbooks may lack CalcProperties
        pass

    with tempfile.TemporaryDirectory(prefix="cellproof_soffice_") as tmp:
        tmp_path = Path(tmp)
        in_dir = tmp_path / "in"
        out_dir = tmp_path / "out"
        in_dir.mkdir()
        out_dir.mkdir()
        input_path = in_dir / f"case_{case_index}.xlsx"
        workbook.save(input_path)

        output_path = _convert(input_path, out_dir, timeout=timeout)
        evaluated = openpyxl.load_workbook(output_path, data_only=True, keep_links=True)
        outputs = {output_id: _read_ref(evaluated, ref) for output_id, ref in output_refs.items()}
        intermediates = None
        if intermediate_refs:
            intermediates = {ref: _read_ref(evaluated, ref) for ref in intermediate_refs}
        return outputs, intermediates


def evaluate_batch(
    workbook_path: Path,
    input_mapping: Dict[str, str],
    output_refs: Dict[str, str],
    cases: Sequence[Dict[str, Any]],
    intermediate_refs: Optional[Sequence[str]] = None,
    capture_intermediates_for_case_ids: Optional[Sequence[str]] = None,
    case_timeout: float = 60.0,
) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Dict[str, dict]]]]:
    if shutil.which("soffice") is None:
        raise SofficeUnavailable("soffice binary is not installed")

    capture = set(capture_intermediates_for_case_ids or [])
    results: List[Dict[str, Any]] = []
    intermediates: Dict[str, Dict[str, dict]] = {}

    for index, case in enumerate(cases):
        case_id = str(case.get("caseId", ""))
        capture_refs = intermediate_refs if case_id in capture else None
        try:
            outputs, case_intermediates = _evaluate_case(
                workbook_path,
                index,
                input_mapping,
                output_refs,
                case,
                capture_refs,
                timeout=case_timeout,
            )
            results.append({"caseId": case_id, "outputs": outputs})
            if case_intermediates is not None:
                intermediates[case_id] = case_intermediates
        except Exception as exc:  # noqa: BLE001
            results.append(
                {
                    "caseId": case_id,
                    "outputs": {},
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )

    return results, intermediates or None


__all__ = ["SofficeUnavailable", "cell_value_from_openpyxl", "evaluate_batch"]
