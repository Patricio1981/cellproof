"""Modal app definition for the CellProof LibreOffice oracle.

Deploy from ``services/oracle-modal``::

    modal deploy cellproof_oracle/modal_app.py

Phase 1 deliberately does not deploy; the same FastAPI app is fully testable
locally with ``uvicorn cellproof_oracle.app:app``.
"""

from __future__ import annotations

import modal

APP_NAME = "cellproof-oracle-modal"

image = (
    modal.Image.from_registry("debian:trixie-slim", add_python="3.11")
    .apt_install(
        "libreoffice-calc",
        "libreoffice-script-provider-python",
        "python3-uno",
        "fonts-liberation",
        "fonts-dejavu-core",
    )
    .pip_install(
        "openpyxl",
        "fastapi",
        "uvicorn[standard]",
        "python-multipart",
        "pydantic",
    )
    .add_local_python_source("cellproof_oracle")
)

app = modal.App(APP_NAME)


@app.cls(image=image, scaledown_window=300)
class OracleService:
    @modal.enter()
    def enter(self) -> None:
        # Start the resident LibreOffice UNO daemon and capture its version once.
        from cellproof_oracle.runtime import get_runtime

        self.runtime = get_runtime()
        self.runtime.startup()

    @modal.asgi_app()
    def web(self):
        from cellproof_oracle.app import create_app

        return create_app(self.runtime)
