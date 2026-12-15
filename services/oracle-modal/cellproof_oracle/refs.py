"""Sheet-qualified A1 reference helpers shared by the inspector and the engines.

Every reference that leaves this service must be sheet-qualified and match the
frozen ``CellRef`` contract (``${string}!${string}``), e.g. ``Quote!B12`` or
``'Tiered Rates'!A2:C40``.
"""

from __future__ import annotations

import re
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Set, Tuple

#: Matches ``$A$1`` or ``$A$1:$C$40`` (absolute markers optional).
CELL_COORD_RE = re.compile(
    r"^\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$"
)

#: A sheet-qualified reference inside a formula. Quoted sheet names may contain
#: escaped single quotes (``'Bob''s Sheet'``).
SHEET_REF_RE = re.compile(
    r"(?:(?P<quoted>'(?:[^']|'')+')|(?P<plain>[A-Za-z_][A-Za-z0-9_.]*))!"
    r"\$?(?P<c1>[A-Za-z]{1,3})\$?(?P<r1>\d+)"
    r"(?::\$?(?P<c2>[A-Za-z]{1,3})\$?(?P<r2>\d+))?"
)

#: An unqualified cell/range reference. Negative lookbehind/ahead keep it away
#: from function names (``LOG10(``), sheet-qualified tails (``Sheet!A1``) and
#: the second half of a range (``A1:B2``).
UNQUALIFIED_REF_RE = re.compile(
    r"(?<![A-Za-z0-9_.$:!])\$?([A-Za-z]{1,3})\$?(\d+)"
    r"(?::\$?([A-Za-z]{1,3})\$?(\d+))?"
    r"(?![A-Za-z0-9_(])"
)

#: Identifier-ish token used to find defined names in formulas.
NAME_RE = re.compile(r"(?<![A-Za-z0-9_.$!])([A-Za-z_\\][A-Za-z0-9_.]*)(?![A-Za-z0-9_(])")

STRING_LITERAL_RE = re.compile(r'"(?:[^"]|"")*"')

_PLAIN_SHEET_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")
_CELL_LIKE_RE = re.compile(r"^[A-Za-z]{1,3}\d+$")

MAX_COLUMN = 16384  # XFD
MAX_ROW = 1048576


class InvalidCellRef(ValueError):
    """Raised when a client-supplied reference cannot be parsed."""


def unquote_sheet(sheet: str) -> str:
    sheet = sheet.strip()
    if len(sheet) >= 2 and sheet[0] == "'" and sheet[-1] == "'":
        return sheet[1:-1].replace("''", "'")
    return sheet


def quote_sheet(sheet: str) -> str:
    """Quote a sheet name when Excel/Calc requires it."""
    if _PLAIN_SHEET_RE.fullmatch(sheet) and not _CELL_LIKE_RE.fullmatch(sheet):
        return sheet
    return "'" + sheet.replace("'", "''") + "'"


def normalize_coord(coord: str) -> str:
    coord = coord.strip().replace("$", "").upper()
    if not CELL_COORD_RE.fullmatch(coord):
        raise InvalidCellRef(f"Invalid A1 coordinate: {coord!r}")
    return coord


def make_ref(sheet: str, coord: str) -> str:
    return f"{quote_sheet(unquote_sheet(sheet))}!{normalize_coord(coord)}"


def split_cell_ref(ref: str) -> Tuple[str, str]:
    """Split a sheet-qualified reference into ``(sheet, coord)``.

    The sheet name is returned unquoted; the coordinate is normalised (no ``$``,
    upper-case).
    """
    if not isinstance(ref, str) or "!" not in ref:
        raise InvalidCellRef(f"Cell reference must be sheet-qualified: {ref!r}")
    raw_sheet, raw_coord = ref.rsplit("!", 1)
    sheet = unquote_sheet(raw_sheet)
    if not sheet:
        raise InvalidCellRef(f"Cell reference has an empty sheet name: {ref!r}")
    coord = normalize_coord(raw_coord)
    _validate_bounds(coord)
    return sheet, coord


def _validate_bounds(coord: str) -> None:
    start, _, end = coord.partition(":")
    for part in (start, end):
        if not part:
            continue
        m = re.fullmatch(r"([A-Z]{1,3})(\d+)", part)
        if not m:
            raise InvalidCellRef(f"Invalid A1 coordinate: {coord!r}")
        col = column_index(m.group(1))
        row = int(m.group(2))
        if col > MAX_COLUMN or row > MAX_ROW or row < 1:
            raise InvalidCellRef(f"Cell coordinate out of bounds: {coord!r}")


def is_range(coord: str) -> bool:
    return ":" in coord


def column_index(letters: str) -> int:
    value = 0
    for ch in letters.upper():
        value = value * 26 + (ord(ch) - ord("A") + 1)
    return value


def column_letters(index: int) -> str:
    if index < 1:
        raise ValueError("column index must be >= 1")
    letters: List[str] = []
    while index:
        index, rem = divmod(index - 1, 26)
        letters.append(chr(ord("A") + rem))
    return "".join(reversed(letters))


def split_coord(coord: str) -> Tuple[int, int]:
    """Return ``(column_index, row)`` for a single cell coordinate."""
    m = re.fullmatch(r"\$?([A-Za-z]{1,3})\$?(\d+)", coord.strip())
    if not m:
        raise InvalidCellRef(f"Not a single cell coordinate: {coord!r}")
    return column_index(m.group(1)), int(m.group(2))


def range_bounds(coord: str) -> Tuple[int, int, int, int]:
    """Return ``(min_col, min_row, max_col, max_row)`` for a cell or range."""
    start, sep, end = coord.partition(":")
    c1, r1 = split_coord(start)
    if not sep:
        return c1, r1, c1, r1
    c2, r2 = split_coord(end)
    return min(c1, c2), min(r1, r2), max(c1, c2), max(r1, r2)


def expand_range(sheet: str, coord: str, limit: int = 50_000) -> Optional[Set[Tuple[str, str]]]:
    """Expand a range into ``(sheet, coord)`` tuples, or ``None`` if too large."""
    min_col, min_row, max_col, max_row = range_bounds(coord)
    size = (max_col - min_col + 1) * (max_row - min_row + 1)
    if size > limit:
        return None
    out: Set[Tuple[str, str]] = set()
    for col in range(min_col, max_col + 1):
        letters = column_letters(col)
        for row in range(min_row, max_row + 1):
            out.add((sheet, f"{letters}{row}"))
    return out


def _coord_from_match(
    m: "re.Match[str]",
    c1: object,
    r1: object,
    c2: Optional[object] = None,
    r2: Optional[object] = None,
) -> str:
    first = f"{m.group(c1)}{m.group(r1)}"  # type: ignore[arg-type]
    if c2 is not None and m.group(c2):  # type: ignore[arg-type]
        return f"{first}:{m.group(c2)}{m.group(r2)}"  # type: ignore[arg-type]
    return first


def extract_refs(
    formula: str,
    default_sheet: Optional[str],
    named_refs: Optional[Dict[str, Sequence[str]]] = None,
) -> List[str]:
    """Extract every upstream reference from a formula as canonical CellRefs.

    String literals are ignored, OOXML defined names are resolved through
    ``named_refs`` (case-insensitive), and unqualified references are qualified
    with ``default_sheet``.
    """
    if not formula:
        return []
    named_refs = named_refs or {}
    text = STRING_LITERAL_RE.sub(" ", formula)

    refs: List[str] = []

    # 1. Sheet-qualified references.
    for m in SHEET_REF_RE.finditer(text):
        sheet = unquote_sheet(m.group("quoted") or m.group("plain"))
        coord = _coord_from_match(m, "c1", "r1", "c2", "r2")
        refs.append(make_ref(sheet, coord))

    # Remove them so the unqualified pass cannot match their tails.
    text = SHEET_REF_RE.sub(" ", text)

    # 2. Defined names (workbook and sheet scoped).
    for m in NAME_RE.finditer(text):
        token = m.group(1)
        resolved = named_refs.get(token.upper())
        if resolved:
            refs.extend(resolved)

    # 3. Unqualified references.
    if default_sheet:
        for m in UNQUALIFIED_REF_RE.finditer(text):
            coord = _coord_from_match(m, 1, 2, 3, 4)
            refs.append(make_ref(default_sheet, coord))

    # Stable de-duplication.
    seen: Set[str] = set()
    unique: List[str] = []
    for ref in refs:
        if ref not in seen:
            seen.add(ref)
            unique.append(ref)
    return unique


def refs_to_cells(refs: Iterable[str]) -> Iterator[Tuple[str, str]]:
    for ref in refs:
        sheet, coord = split_cell_ref(ref)
        if not is_range(coord):
            yield sheet, coord
