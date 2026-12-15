"""Static ``.xlsx`` inspector: structure, dependency graph, formula audit and I/O hints.

Everything here uses ``openpyxl`` only (no LibreOffice), so ``/inspect`` is fast
and safe to run before a workbook is ever evaluated.
"""

from __future__ import annotations

import datetime as _dt
import io
import re
import time
import zipfile
from decimal import Decimal
from typing import Any, Dict, Iterable, Iterator, List, Optional, Set, Tuple

import openpyxl
from openpyxl.cell.cell import Cell
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.worksheet import Worksheet

from . import cache
from .models import (
    EXCEL_ERROR_CODES,
    FormulaAudit,
    InputFieldSpec,
    InspectResponse,
    OutputFieldSpec,
    SheetCellPreview,
    SheetPreview,
    boolean_value,
    empty_value,
    error_value,
    number_value,
    string_value,
)
from .refs import (
    InvalidCellRef,
    column_letters,
    expand_range,
    extract_refs,
    is_range,
    make_ref,
    split_cell_ref,
    split_coord,
)

EXCEL_EPOCH = _dt.datetime(1899, 12, 30)

#: Formulas that reference external workbooks (``[Book.xlsx]Sheet!A1``).
EXTERNAL_LINK_RE = re.compile(r"(\[[^\]]*\.xlsx?\])|(\.xlsx?!)", re.IGNORECASE)

#: Function names, including OOXML ``_xlfn.`` / ``_xlfn._xlws.`` prefixes.
FUNCTION_RE = re.compile(r"([A-Z_][A-Z0-9_.]*)\s*\(")
OOXML_PREFIX_RE = re.compile(r"^_?XLFN\.(?:_?XLWS\.)?")

WHITELISTED_FUNCTIONS = frozenset(
    {
        # Aggregation
        "SUM",
        "AVERAGE",
        "MIN",
        "MAX",
        "COUNT",
        "COUNTA",
        "SUMIF",
        "SUMIFS",
        "COUNTIF",
        "COUNTIFS",
        "SUMPRODUCT",
        # Logic / errors
        "IF",
        "IFS",
        "AND",
        "OR",
        "NOT",
        "IFERROR",
        "ISBLANK",
        "ISNUMBER",
        "TRUE",
        "FALSE",
        # Rounding / math
        "ROUND",
        "ROUNDUP",
        "ROUNDDOWN",
        "INT",
        "ABS",
        "MOD",
        # Lookup / reference
        "VLOOKUP",
        "HLOOKUP",
        "INDEX",
        "MATCH",
        "CHOOSE",
        # Text
        "CONCAT",
        "CONCATENATE",
        "LEFT",
        "RIGHT",
        "MID",
        "LEN",
        "UPPER",
        "LOWER",
        "TRIM",
    }
)

VOLATILE_FUNCTIONS = frozenset({"TODAY", "NOW", "RAND", "RANDBETWEEN", "OFFSET", "INDIRECT"})
BLOCKED_FUNCTIONS = frozenset({"WEBSERVICE", "HYPERLINK"})
DYNAMIC_ARRAY_FUNCTIONS = frozenset({"SEQUENCE", "FILTER", "UNIQUE", "ANCHORARRAY", "SORT"})

LOOKUP_FUNCTIONS = frozenset(
    {"VLOOKUP", "HLOOKUP", "XLOOKUP", "INDEX", "MATCH", "SUMIF", "SUMIFS", "COUNTIF", "COUNTIFS"}
)

OUTPUT_LABEL_RE = re.compile(r"\b(total|price|tax|margin|net|result)\b", re.IGNORECASE)


class InvalidWorkbookError(ValueError):
    """The uploaded bytes are not a readable ``.xlsx``/``.xlsm`` workbook."""


# ---------------------------------------------------------------------------
# Generic cell helpers
# ---------------------------------------------------------------------------


def _iter_cells(ws: Worksheet) -> Iterator[Cell]:
    allocated = getattr(ws, "_cells", None)
    if allocated is not None:
        for cell in sorted(allocated.values(), key=lambda c: (c.row, c.column)):
            if cell.value is not None:
                yield cell
        return
    for row in ws.iter_rows():
        for cell in row:
            if cell.value is not None:
                yield cell


def _formula_of(cell: Cell) -> Optional[str]:
    value = cell.value
    if isinstance(value, str):
        return value if value.startswith("=") else None
    text = getattr(value, "text", None)
    if isinstance(text, str):
        return text if text.startswith("=") else f"={text}"
    return None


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


def _value_to_cell_value(value: Any, data_type: Optional[str] = None) -> dict:
    if value is None:
        # openpyxl stores a formula result of "" as ``None`` with data_type "str".
        if data_type == "str":
            return string_value("")
        return empty_value()
    if isinstance(value, bool):
        return boolean_value(value)
    if isinstance(value, (int, float, Decimal)):
        return number_value(float(value))
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time, _dt.timedelta)):
        return number_value(_excel_serial(value))
    if isinstance(value, str):
        if value in EXCEL_ERROR_CODES:
            return error_value(value)
        return string_value(value)
    return string_value(str(value))


def _cached_value(cell: Cell) -> dict:
    return _value_to_cell_value(cell.value, cell.data_type)


def _decimals_from_format(number_format: Optional[str]) -> Optional[int]:
    if not number_format:
        return None
    first = number_format.find(".")
    if first < 0:
        return None
    count = 0
    for ch in number_format[first + 1 :]:
        if ch in "0#":
            count += 1
        elif ch in "%,;@ ":
            break
        else:
            break
    return count


def _format_number(value: float, number_format: Optional[str]) -> str:
    fmt = number_format or "General"
    decimals = _decimals_from_format(fmt)
    if "%" in fmt:
        decimals = 2 if decimals is None else decimals
        return f"{value * 100:.{decimals}f}%"
    if decimals is not None:
        return f"{value:.{decimals}f}"
    if float(value).is_integer():
        return str(int(value))
    return repr(float(value))


def _formatted_value(value: Any, number_format: Optional[str]) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, (int, float, Decimal)):
        return _format_number(float(value), number_format)
    return str(value)


def _is_number_format_highlight(number_format: Optional[str]) -> bool:
    if not number_format:
        return False
    return any(symbol in number_format for symbol in ("%", "$", "€", "£", "¥"))


def _number_format_is_numeric(number_format: Optional[str]) -> bool:
    if not number_format:
        return False
    fmt = number_format.lower()
    return any(token in fmt for token in ("0", "#", "%", "$", "€", "£", "¥"))


# ---------------------------------------------------------------------------
# Defined names
# ---------------------------------------------------------------------------


def _split_areas(text: str) -> List[str]:
    parts: List[str] = []
    current: List[str] = []
    in_quotes = False
    i = 0
    while i < len(text):
        ch = text[i]
        if ch == "'":
            if in_quotes and i + 1 < len(text) and text[i + 1] == "'":
                current.append("''")
                i += 2
                continue
            in_quotes = not in_quotes
            current.append(ch)
        elif ch == "," and not in_quotes:
            parts.append("".join(current))
            current = []
        else:
            current.append(ch)
        i += 1
    parts.append("".join(current))
    return [p.strip() for p in parts if p.strip()]


def _defined_name_refs(defn: DefinedName, default_sheet: Optional[str]) -> List[str]:
    refs: List[str] = []
    try:
        destinations = list(defn.destinations)
    except Exception:
        destinations = []
    for sheet, coord in destinations:
        for area in _split_areas(str(coord)):
            area = area.lstrip("=").strip()
            if not area or "#REF" in area.upper():
                continue
            try:
                refs.append(make_ref(sheet, area))
            except InvalidCellRef:
                continue
    if not refs:
        attr_text = getattr(defn, "attr_text", None) or ""
        try:
            refs.extend(extract_refs(attr_text, default_sheet, {}))
        except Exception:
            pass
    return _dedupe(refs)


def resolve_defined_names(wb: openpyxl.Workbook) -> Dict[str, List[str]]:
    """Return ``{UPPER_NAME: [CellRef, ...]}`` for workbook and sheet names."""
    resolved: Dict[str, List[str]] = {}
    default_sheet = wb.sheetnames[0] if wb.sheetnames else None

    for name, defn in wb.defined_names.items():
        refs = _defined_name_refs(defn, default_sheet)
        if refs:
            resolved.setdefault(name.upper(), []).extend(refs)

    for ws in wb.worksheets:
        for name, defn in ws.defined_names.items():
            refs = _defined_name_refs(defn, ws.title)
            if refs:
                resolved.setdefault(name.upper(), []).extend(refs)

    return {name: _dedupe(refs) for name, refs in resolved.items()}


def _dedupe(items: Iterable[str]) -> List[str]:
    seen: Set[str] = set()
    out: List[str] = []
    for item in items:
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out


# ---------------------------------------------------------------------------
# Formula audit
# ---------------------------------------------------------------------------


def _function_names(formula: str) -> List[str]:
    names: List[str] = []
    for match in FUNCTION_RE.finditer(formula.upper()):
        name = OOXML_PREFIX_RE.sub("", match.group(1))
        if name:
            names.append(name)
    return names


def _audit_formulas(
    formulas: Iterable[str], has_macros: bool, has_external_links: bool
) -> FormulaAudit:
    whitelisted: Set[str] = set()
    best_effort: Set[str] = set()
    volatile: Set[str] = set()
    blocked: Set[str] = set()
    warnings: List[str] = []
    blocking_reasons: List[str] = []

    if has_macros:
        blocking_reasons.append(
            "Workbook contains VBA macros (vbaProject.bin / .xlsm); macro workbooks are out of scope."
        )
    if has_external_links:
        blocking_reasons.append(
            "Workbook contains external workbook links; external references cannot be evaluated safely."
        )

    for formula in formulas:
        for name in _function_names(formula):
            if name in BLOCKED_FUNCTIONS:
                blocked.add(name)
            elif name in VOLATILE_FUNCTIONS:
                volatile.add(name)
            elif name in DYNAMIC_ARRAY_FUNCTIONS:
                best_effort.add(name)
            elif name in WHITELISTED_FUNCTIONS:
                whitelisted.add(name)
            else:
                best_effort.add(name)

    for name in sorted(volatile):
        warnings.append(
            f"Volatile function {name} is frozen at the LibreOffice evaluation snapshot."
        )
    for name in sorted(DYNAMIC_ARRAY_FUNCTIONS & best_effort):
        warnings.append(
            f"Dynamic array function {name} is best-effort; its spill range may not be fully captured."
        )
    if blocked:
        blocking_reasons.append(
            "Blocked function(s) detected: " + ", ".join(sorted(blocked)) + "."
        )

    return FormulaAudit(
        whitelistedFunctions=sorted(whitelisted),
        bestEffortFunctions=sorted(best_effort),
        volatileFunctions=sorted(volatile),
        blockedFunctions=sorted(blocked),
        hasMacros=has_macros,
        hasExternalLinks=has_external_links,
        blockingReasons=blocking_reasons,
        warnings=warnings,
    )


# ---------------------------------------------------------------------------
# Data validation
# ---------------------------------------------------------------------------


def _dv_covers(dv: Any, row: int, col: int) -> bool:
    sqref = getattr(dv, "sqref", None)
    if sqref is None:
        return False
    try:
        ranges = sqref.ranges
    except AttributeError:
        ranges = []
    for rng in ranges:
        try:
            min_col, min_row, max_col, max_row = rng.bounds
        except Exception:
            continue
        if min_row <= row <= max_row and min_col <= col <= max_col:
            return True
    return False


def _validation_for(ws: Worksheet, row: int, col: int) -> Optional[Any]:
    validations = getattr(getattr(ws, "data_validations", None), "dataValidation", None) or []
    for dv in validations:
        if _dv_covers(dv, row, col):
            return dv
    return None


def _list_options_from_range(
    ref: str, default_sheet: str, cached_wb: openpyxl.Workbook
) -> List[str]:
    try:
        sheet, coord = split_cell_ref(ref)
    except InvalidCellRef:
        try:
            sheet, coord = default_sheet, ref.replace("$", "")
        except Exception:
            return []
    if sheet not in cached_wb.sheetnames:
        return []
    ws = cached_wb[sheet]
    cells = expand_range(sheet, coord, limit=5000)
    if cells is None:
        return []
    options: List[str] = []
    for cell_sheet, cell_coord in sorted(cells, key=lambda sc: split_coord(sc[1])[::-1]):
        row = int(re.sub(r"[A-Za-z]", "", cell_coord))
        col_letters = re.sub(r"\d", "", cell_coord)
        value = ws.cell(row=row, column=_column_index(col_letters)).value
        if value is None:
            continue
        text = str(value)
        if text.strip():
            options.append(text.strip())
    return options


def _column_index(letters: str) -> int:
    value = 0
    for ch in letters.upper():
        value = value * 26 + (ord(ch) - ord("A") + 1)
    return value


def _list_options(dv: Any, default_sheet: str, cached_wb: openpyxl.Workbook) -> List[str]:
    formula1 = getattr(dv, "formula1", None)
    if not formula1:
        return []
    formula1 = str(formula1).strip()
    if len(formula1) >= 2 and formula1.startswith('"') and formula1.endswith('"'):
        inner = formula1[1:-1].replace('""', '"')
        return [part.strip() for part in inner.split(",") if part.strip()]
    try:
        refs = extract_refs(formula1, default_sheet, {})
    except Exception:
        return []
    options: List[str] = []
    for ref in refs:
        options.extend(_list_options_from_range(ref, default_sheet, cached_wb))
    return _dedupe(options)


def _validation_bounds(dv: Any) -> Tuple[Optional[float], Optional[float]]:
    if getattr(dv, "type", None) not in ("whole", "decimal"):
        return None, None
    if getattr(dv, "operator", None) not in ("between", "notBetween"):
        return None, None

    def _number(text: Any) -> Optional[float]:
        try:
            return float(str(text).strip())
        except (TypeError, ValueError):
            return None

    return _number(getattr(dv, "formula1", None)), _number(getattr(dv, "formula2", None))


# ---------------------------------------------------------------------------
# Inspector
# ---------------------------------------------------------------------------


def _zip_names(data: bytes) -> List[str]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            return zf.namelist()
    except zipfile.BadZipFile as exc:
        raise InvalidWorkbookError("Uploaded bytes are not a valid .xlsx/.xlsm zip archive") from exc


def inspect_workbook(data: bytes, filename: str) -> InspectResponse:
    started = time.perf_counter()
    if not data:
        raise InvalidWorkbookError("Workbook payload is empty")

    names = _zip_names(data)
    lower_names = [n.lower() for n in names]

    is_macro_extension = filename.lower().endswith((".xlsm", ".xltm"))
    zip_has_vba = any(n.endswith("vbaproject.bin") for n in lower_names)
    has_macros = is_macro_extension or zip_has_vba

    try:
        wb = openpyxl.load_workbook(
            io.BytesIO(data), data_only=False, keep_vba=False, keep_links=True
        )
        cached_wb = openpyxl.load_workbook(
            io.BytesIO(data), data_only=True, keep_vba=False, keep_links=True
        )
    except Exception as exc:  # noqa: BLE001 - openpyxl raises many exception types
        raise InvalidWorkbookError(f"Could not read workbook: {exc}") from exc

    if getattr(wb, "vba_archive", None) is not None and is_macro_extension:
        has_macros = True

    named_refs = resolve_defined_names(wb)

    formula_cells: Dict[Tuple[str, str], str] = {}
    raw_by_cell: Dict[Tuple[str, str], Any] = {}
    number_format_by_cell: Dict[Tuple[str, str], str] = {}
    data_type_by_cell: Dict[Tuple[str, str], str] = {}
    formulas: List[str] = []
    has_external_links = any("externallinks/" in n for n in lower_names) or bool(
        getattr(wb, "_external_links", None)
    )

    for ws in wb.worksheets:
        cached_ws = cached_wb[ws.title] if ws.title in cached_wb.sheetnames else ws
        for cell in _iter_cells(ws):
            coord = cell.coordinate.upper()
            key = (ws.title, coord)
            formula = _formula_of(cell)
            cached_cell = cached_ws.cell(row=cell.row, column=cell.column)
            raw_by_cell[key] = cached_cell.value
            data_type_by_cell[key] = cached_cell.data_type
            if cell.number_format:
                number_format_by_cell[key] = cell.number_format
            if formula is not None:
                formula_cells[key] = formula
                formulas.append(formula)
                if EXTERNAL_LINK_RE.search(formula):
                    has_external_links = True

    formula_audit = _audit_formulas(formulas, has_macros, has_external_links)

    # Dependency graph (sheet-qualified, ranges kept as ranges).
    dependency_graph: Dict[str, List[str]] = {}
    single_upstream: Set[Tuple[str, str]] = set()
    for (sheet, coord), formula in formula_cells.items():
        ref = make_ref(sheet, coord)
        deps = extract_refs(formula, sheet, named_refs)
        dependency_graph[ref] = deps
        for dep in deps:
            dep_sheet, dep_coord = split_cell_ref(dep)
            if not is_range(dep_coord):
                single_upstream.add((dep_sheet, dep_coord))

    # Cells inside lookup tables must not be suggested as inputs.
    lookup_table_cells: Set[Tuple[str, str]] = set()
    for (sheet, coord), formula in formula_cells.items():
        upper = formula.upper()
        if not any(f"{name}(" in upper.replace(" ", "") for name in LOOKUP_FUNCTIONS):
            continue
        for dep in dependency_graph.get(make_ref(sheet, coord), []):
            dep_sheet, dep_coord = split_cell_ref(dep)
            if is_range(dep_coord):
                expanded = expand_range(dep_sheet, dep_coord)
                if expanded:
                    lookup_table_cells |= expanded

    suggested_inputs = _suggest_inputs(
        single_upstream,
        formula_cells,
        raw_by_cell,
        number_format_by_cell,
        data_type_by_cell,
        lookup_table_cells,
        wb,
        cached_wb,
    )
    suggested_outputs = _suggest_outputs(
        formula_cells,
        dependency_graph,
        raw_by_cell,
        data_type_by_cell,
        number_format_by_cell,
    )

    # Sheet previews.
    sheets: List[SheetPreview] = []
    for ws in wb.worksheets:
        cached_ws = cached_wb[ws.title] if ws.title in cached_wb.sheetnames else ws
        previews: List[SheetCellPreview] = []
        for cell in _iter_cells(ws):
            coord = cell.coordinate.upper()
            formula = _formula_of(cell)
            cached_cell = cached_ws.cell(row=cell.row, column=cell.column)
            number_format = cell.number_format or None
            previews.append(
                SheetCellPreview(
                    ref=make_ref(ws.title, coord),
                    row=cell.row,
                    col=cell.column,
                    rawFormula=formula,
                    cachedValue=_cached_value(cached_cell),
                    formattedValue=_formatted_value(cached_cell.value, number_format),
                    numberFormat=number_format,
                )
            )
        sheets.append(
            SheetPreview(
                name=ws.title,
                maxRow=int(ws.max_row or 0),
                maxCol=int(ws.max_column or 0),
                cells=previews,
            )
        )

    workbook_hash = cache.sha256_hex(data)
    cache.store(data, workbook_hash)
    latency_ms = (time.perf_counter() - started) * 1000.0

    return InspectResponse(
        workbookHash=workbook_hash,
        filename=filename,
        sheets=sheets,
        dependencyGraph=dependency_graph,
        formulaAudit=formula_audit,
        suggestedInputs=suggested_inputs,
        suggestedOutputs=suggested_outputs,
        inspectLatencyMs=round(latency_ms, 3),
    )


def _adjacent_label(
    sheet: str,
    coord: str,
    raw_by_cell: Dict[Tuple[str, str], Any],
    formula_cells: Dict[Tuple[str, str], str],
) -> Optional[str]:
    col, row = split_coord(coord)
    candidates: List[Tuple[int, int]] = []
    if col > 1:
        candidates.append((col - 1, row))
    if row > 1:
        candidates.append((col, row - 1))
    for c, r in candidates:
        key = (sheet, f"{column_letters(c)}{r}")
        if key in formula_cells:
            continue
        value = raw_by_cell.get(key)
        if isinstance(value, str) and value.strip() and not value.startswith("="):
            return value.strip()
    return None


def _slug(text: str, fallback: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.strip().lower()).strip("_")
    if not slug:
        slug = re.sub(r"[^a-z0-9]+", "_", fallback.lower()).strip("_")
    return slug or "field"


def _unique_id(base: str, used: Set[str]) -> str:
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}_{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def _suggest_inputs(
    single_upstream: Set[Tuple[str, str]],
    formula_cells: Dict[Tuple[str, str], str],
    raw_by_cell: Dict[Tuple[str, str], Any],
    number_format_by_cell: Dict[Tuple[str, str], str],
    data_type_by_cell: Dict[Tuple[str, str], str],
    lookup_table_cells: Set[Tuple[str, str]],
    wb: openpyxl.Workbook,
    cached_wb: openpyxl.Workbook,
) -> List[InputFieldSpec]:
    used_ids: Set[str] = set()
    suggestions: List[InputFieldSpec] = []

    def sort_key(key: Tuple[str, str]) -> Tuple[str, int, int]:
        col, row = split_coord(key[1])
        return key[0], row, col

    for sheet, coord in sorted(single_upstream, key=sort_key):
        key = (sheet, coord)
        if key in formula_cells or key in lookup_table_cells:
            continue
        label = _adjacent_label(sheet, coord, raw_by_cell, formula_cells)
        if not label:
            continue

        ws = wb[sheet]
        col, row = split_coord(coord)
        dv = _validation_for(ws, row, col)
        options = _list_options(dv, sheet, cached_wb) if dv is not None else []
        raw = raw_by_cell.get(key)
        data_type = data_type_by_cell.get(key)
        number_format = number_format_by_cell.get(key)

        if options:
            value_type = "enum"
        elif isinstance(raw, bool):
            value_type = "boolean"
        elif isinstance(raw, (int, float, Decimal)):
            value_type = "number"
        elif isinstance(raw, str):
            value_type = "string"
        elif _number_format_is_numeric(number_format):
            value_type = "number"
        else:
            value_type = "string"

        min_value, max_value = _validation_bounds(dv) if dv is not None else (None, None)

        suggestions.append(
            InputFieldSpec(
                id=_unique_id(_slug(label, f"{sheet}_{coord}"), used_ids),
                cellRef=make_ref(sheet, coord),
                label=label,
                valueType=value_type,  # type: ignore[arg-type]
                defaultValue=_value_to_cell_value(raw, data_type),
                min=min_value,
                max=max_value,
                enumOptions=options or None,
                allowEmpty=True,
                allowInvalid=False,
            )
        )

    return suggestions


def _suggest_outputs(
    formula_cells: Dict[Tuple[str, str], str],
    dependency_graph: Dict[str, List[str]],
    raw_by_cell: Dict[Tuple[str, str], Any],
    data_type_by_cell: Dict[Tuple[str, str], str],
    number_format_by_cell: Dict[Tuple[str, str], str],
) -> List[OutputFieldSpec]:
    # Cells consumed by another formula are intermediate steps.
    upstream_covered: Set[Tuple[str, str]] = set()
    for deps in dependency_graph.values():
        for dep in deps:
            dep_sheet, dep_coord = split_cell_ref(dep)
            if is_range(dep_coord):
                expanded = expand_range(dep_sheet, dep_coord)
                if expanded:
                    upstream_covered |= expanded
            else:
                upstream_covered.add((dep_sheet, dep_coord))

    used_ids: Set[str] = set()
    outputs: List[OutputFieldSpec] = []

    def sort_key(key: Tuple[str, str]) -> Tuple[str, int, int]:
        col, row = split_coord(key[1])
        return key[0], row, col

    for sheet, coord in sorted(formula_cells, key=sort_key):
        ref = make_ref(sheet, coord)
        terminal = (sheet, coord) not in upstream_covered
        label = _adjacent_label(sheet, coord, raw_by_cell, formula_cells)
        number_format = number_format_by_cell.get((sheet, coord))
        keyword_hit = bool(label and OUTPUT_LABEL_RE.search(label))
        format_hit = _is_number_format_highlight(number_format)

        if not (terminal or keyword_hit or format_hit):
            continue

        raw = raw_by_cell.get((sheet, coord))
        data_type = data_type_by_cell.get((sheet, coord))
        cell_value = _value_to_cell_value(raw, data_type)
        if cell_value["kind"] == "number":
            value_type = "number"
        elif cell_value["kind"] == "boolean":
            value_type = "boolean"
        elif cell_value["kind"] == "string":
            value_type = "string"
        else:
            value_type = "mixed"

        display_label = label or f"{sheet}!{coord}"
        outputs.append(
            OutputFieldSpec(
                id=_unique_id(_slug(display_label, f"{sheet}_{coord}"), used_ids),
                cellRef=ref,
                label=display_label,
                valueType=value_type,  # type: ignore[arg-type]
                numberFormat=None
                if not number_format or number_format == "General"
                else number_format,
                formula=formula_cells[(sheet, coord)],
                dependencyRefs=list(dependency_graph.get(ref, [])),
            )
        )

    return outputs
