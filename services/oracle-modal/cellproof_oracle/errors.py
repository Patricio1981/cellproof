"""LibreOffice error-code to Excel error-code mapping (specs/03_MODULES_SPEC.md §1)."""

from __future__ import annotations

from typing import Optional

from .models import EXCEL_ERROR_CODES

#: LibreOffice ``cell.getError()`` values.
ERROR_CODE_MAP = {
    532: "#DIV/0!",
    32767: "#N/A",
    519: "#VALUE!",
    504: "#VALUE!",
    524: "#REF!",
    525: "#NAME?",
    502: "#NUM!",  # invalid argument
    503: "#NUM!",  # numeric overflow
    511: "#NULL!",
}


def excel_error_from_code(code: int, fallback_text: Optional[str] = None) -> str:
    """Map a numeric LibreOffice error code to a frozen ``ExcelErrorCode``."""
    mapped = ERROR_CODE_MAP.get(code)
    if mapped:
        return mapped
    if fallback_text and fallback_text in EXCEL_ERROR_CODES:
        return fallback_text
    return "#VALUE!"


def excel_error_from_string(text: str) -> Optional[str]:
    """Map a serialized error string (``#N/A`` or ``Err:502``) to an Excel code."""
    if text in EXCEL_ERROR_CODES:
        return text
    if text.startswith("Err:"):
        try:
            return excel_error_from_code(int(text[4:]))
        except ValueError:
            return None
    return None
