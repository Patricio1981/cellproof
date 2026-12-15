"""Process-wide oracle runtime: LibreOffice version + resident UNO engine."""

from __future__ import annotations

import threading
from typing import Optional

from .uno_engine import UnoEngine, detect_libreoffice_version


class OracleRuntime:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._started = False
        self.version = "LibreOffice (unknown)"
        self.uno_engine = UnoEngine()

    def startup(self) -> None:
        with self._lock:
            if self._started:
                return
            self.version = detect_libreoffice_version()
            try:
                self.uno_engine.start()
            except Exception:  # noqa: BLE001 - fallback engine still works
                pass
            self._started = True

    def shutdown(self) -> None:
        with self._lock:
            if not self._started:
                return
            self.uno_engine.stop()
            self._started = False

    @property
    def pyuno_ready(self) -> bool:
        return self.uno_engine.is_ready()

    def refresh_version(self) -> str:
        if not self.version or self.version.endswith("(unknown)"):
            self.version = detect_libreoffice_version()
        return self.version


_runtime: Optional[OracleRuntime] = None
_runtime_lock = threading.Lock()


def get_runtime() -> OracleRuntime:
    global _runtime
    with _runtime_lock:
        if _runtime is None:
            _runtime = OracleRuntime()
        return _runtime
