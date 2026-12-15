"""Pydantic mirrors of the frozen contracts in ``@cellproof/contracts``.

Field names are intentionally camelCase so the JSON payloads match
``packages/contracts/schemas/contracts.schema.json`` byte-for-byte.
"""

from __future__ import annotations

from typing import Annotated, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

CELL_REF_PATTERN = r"^[\s\S]+![\s\S]+$"
WORKBOOK_HASH_PATTERN = r"^[0-9a-fA-F]{64}$"

CellRef = Annotated[str, Field(pattern=CELL_REF_PATTERN)]

ExcelErrorCode = Literal[
    "#DIV/0!",
    "#N/A",
    "#VALUE!",
    "#REF!",
    "#NAME?",
    "#NUM!",
    "#NULL!",
]

EXCEL_ERROR_CODES = frozenset(
    {"#DIV/0!", "#N/A", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"}
)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


# ---------------------------------------------------------------------------
# Cell values
# ---------------------------------------------------------------------------


class NumberCellValue(_StrictModel):
    kind: Literal["number"]
    value: float


class StringCellValue(_StrictModel):
    kind: Literal["string"]
    value: str


class BooleanCellValue(_StrictModel):
    kind: Literal["boolean"]
    value: bool


class EmptyCellValue(_StrictModel):
    kind: Literal["empty"]


class ErrorCellValue(_StrictModel):
    kind: Literal["error"]
    code: ExcelErrorCode


CellValue = Annotated[
    Union[
        NumberCellValue,
        StringCellValue,
        BooleanCellValue,
        EmptyCellValue,
        ErrorCellValue,
    ],
    Field(discriminator="kind"),
]


def number_value(value: float) -> dict:
    return {"kind": "number", "value": float(value)}


def string_value(value: str) -> dict:
    return {"kind": "string", "value": str(value)}


def boolean_value(value: bool) -> dict:
    return {"kind": "boolean", "value": bool(value)}


def empty_value() -> dict:
    return {"kind": "empty"}


def error_value(code: str) -> dict:
    if code not in EXCEL_ERROR_CODES:
        code = "#VALUE!"
    return {"kind": "error", "code": code}


# ---------------------------------------------------------------------------
# Formula audit and I/O suggestions
# ---------------------------------------------------------------------------


class FormulaAudit(_StrictModel):
    whitelistedFunctions: List[str]
    bestEffortFunctions: List[str]
    volatileFunctions: List[str]
    blockedFunctions: List[str]
    hasMacros: bool
    hasExternalLinks: bool
    blockingReasons: List[str]
    warnings: List[str]


InputValueType = Literal["number", "string", "boolean", "enum"]
OutputValueType = Literal["number", "string", "boolean", "mixed"]


class InputFieldSpec(_StrictModel):
    id: str = Field(min_length=1)
    cellRef: CellRef
    label: str
    valueType: InputValueType
    defaultValue: CellValue
    min: Optional[float] = None
    max: Optional[float] = None
    enumOptions: Optional[List[str]] = None
    allowEmpty: bool
    allowInvalid: bool


class OutputFieldSpec(_StrictModel):
    id: str = Field(min_length=1)
    cellRef: CellRef
    label: str
    valueType: OutputValueType
    numberFormat: Optional[str] = None
    formula: Optional[str] = None
    dependencyRefs: List[CellRef]


# ---------------------------------------------------------------------------
# GET /health
# ---------------------------------------------------------------------------


class OracleHealthResponse(_StrictModel):
    ok: bool
    libreofficeVersion: str
    pyunoReady: bool


# ---------------------------------------------------------------------------
# POST /inspect
# ---------------------------------------------------------------------------


class OracleInspectJsonRequest(_StrictModel):
    filename: str = Field(min_length=1)
    workbookBase64: str = Field(min_length=1)


class SheetCellPreview(_StrictModel):
    ref: CellRef
    row: int = Field(ge=1)
    col: int = Field(ge=1)
    rawFormula: Optional[str] = None
    cachedValue: CellValue
    formattedValue: str
    numberFormat: Optional[str] = None


class SheetPreview(_StrictModel):
    name: str
    maxRow: int = Field(ge=0)
    maxCol: int = Field(ge=0)
    cells: List[SheetCellPreview]


class InspectResponse(_StrictModel):
    workbookHash: str = Field(pattern=WORKBOOK_HASH_PATTERN)
    filename: str
    sheets: List[SheetPreview]
    dependencyGraph: Dict[CellRef, List[CellRef]]
    formulaAudit: FormulaAudit
    suggestedInputs: List[InputFieldSpec]
    suggestedOutputs: List[OutputFieldSpec]
    inspectLatencyMs: float = Field(ge=0)


# ---------------------------------------------------------------------------
# POST /evaluate-batch
# ---------------------------------------------------------------------------

TestCaseCategory = Literal["normal", "boundary", "fuzz", "invalid"]


class OracleTestCase(_StrictModel):
    caseId: str = Field(min_length=1)
    category: TestCaseCategory
    inputs: Dict[str, CellValue]


class EvaluateBatchRequest(_StrictModel):
    workbookHash: str = Field(pattern=WORKBOOK_HASH_PATTERN)
    workbookBase64: Optional[str] = None
    inputMapping: Dict[str, CellRef]
    outputRefs: Dict[str, CellRef]
    intermediateRefs: Optional[List[CellRef]] = None
    captureIntermediatesForCaseIds: Optional[List[str]] = None
    cases: List[OracleTestCase]
    enginePreference: Optional[Literal["pyuno", "soffice"]] = None  # type: ignore[assignment]


class EvaluateBatchResultItem(_StrictModel):
    caseId: str
    outputs: Dict[str, CellValue]
    error: Optional[str] = None


class EvaluateBatchResponse(_StrictModel):
    engineUsed: Literal["pyuno", "soffice"]
    libreofficeVersion: str
    fallbackReason: Optional[str] = None
    cacheHit: bool
    totalLatencyMs: float = Field(ge=0)
    perCaseAvgMs: float = Field(ge=0)
    results: List[EvaluateBatchResultItem]
    intermediatesByCaseId: Optional[Dict[str, Dict[CellRef, CellValue]]] = None
