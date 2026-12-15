"""CellProof LibreOffice oracle service (Modal + FastAPI)."""

from .app import app, create_app
from .inspector import inspect_workbook

__all__ = ["app", "create_app", "inspect_workbook"]
