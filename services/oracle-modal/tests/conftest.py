from __future__ import annotations

import hashlib
import io
import os
import sys
from pathlib import Path

import openpyxl
import pytest
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


def build_workbook_bytes() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Calc"

    # Inputs (non-formula cells referenced by formulas, with adjacent labels).
    ws["A1"] = "Value"
    ws["B1"] = 10
    ws["A2"] = "Divisor"
    ws["B2"] = 2
    ws["A3"] = "Item"
    ws["B3"] = "alpha"
    ws["A4"] = "Flag"
    ws["B4"] = True
    ws["A5"] = "Optional"
    ws["B5"] = None
    ws["A22"] = "Color"
    ws["B22"] = "Red"

    # Outputs covering ROUND half-away-from-zero, errors, booleans and text.
    ws["A7"] = "Rounded"
    ws["B7"] = "=ROUND(B1,0)"
    ws["A8"] = "Ratio"
    ws["B8"] = "=B1/B2"
    ws["A9"] = "Lookup"
    ws["B9"] = "=VLOOKUP(B3,$D$2:$E$4,2,FALSE)"
    ws["A10"] = "Overflow"
    ws["B10"] = "=10^1000"
    ws["A11"] = "BadName"
    ws["B11"] = "=NOSUCHFUNCTION(1)"
    ws["A12"] = "FlagOut"
    ws["B12"] = "=IF(B1>0,TRUE(),FALSE())"
    ws["A13"] = "TextOut"
    ws["B13"] = "=B3"
    ws["A14"] = "IsBlank"
    ws["B14"] = '=IF(ISBLANK(B5),"BLANK","NOT_BLANK")'
    ws["A15"] = "EmptyRef"
    ws["B15"] = "=B5"
    ws["A16"] = "EmptyStr"
    ws["B16"] = '=IF(B5="","",B5)'
    ws["A18"] = "Named"
    ws["B18"] = "=InputValue*2"
    ws["A19"] = "Xlfn"
    ws["B19"] = '=_xlfn.CONCAT(B3,"!")'
    ws["A20"] = "BadValue"
    ws["B20"] = '="abc"+1'
    ws["A21"] = "Concat"
    ws["B21"] = '=CONCATENATE(B3,"-",B3)'
    ws["A23"] = "ColorCheck"
    ws["B23"] = '=IF(B22="Red",1,0)'

    # Lookup table (must never be suggested as an input).
    ws["D1"] = "Code"
    ws["E1"] = "Rate"
    ws["D2"] = "a"
    ws["E2"] = 1
    ws["D3"] = "b"
    ws["E3"] = 2
    ws["D4"] = "c"
    ws["E4"] = 3

    validation = DataValidation(type="list", formula1='"Red,Green,Blue"', allow_blank=True)
    ws.add_data_validation(validation)
    validation.add("B22")

    wb.defined_names["InputValue"] = DefinedName("InputValue", attr_text="Calc!$B$1")
    wb.defined_names["LookupTable"] = DefinedName("LookupTable", attr_text="Calc!$D$2:$E$4")

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def build_external_link_workbook_bytes() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Linked"
    ws["A1"] = "External"
    ws["B1"] = "='[Book1.xlsx]Sheet1'!A1"
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture(scope="session")
def cache_dir(tmp_path_factory) -> Path:
    directory = tmp_path_factory.mktemp("cellproof_cache")
    os.environ["CELLPROOF_CACHE_DIR"] = str(directory)
    return directory


@pytest.fixture(scope="session")
def workbook_bytes() -> bytes:
    return build_workbook_bytes()


@pytest.fixture(scope="session")
def workbook_hash(workbook_bytes: bytes) -> str:
    return sha256(workbook_bytes)


@pytest.fixture(scope="session")
def external_link_workbook_bytes() -> bytes:
    return build_external_link_workbook_bytes()


@pytest.fixture(scope="session")
def runtime(cache_dir):
    from cellproof_oracle.runtime import get_runtime

    return get_runtime()


@pytest.fixture(scope="session")
def client(runtime):
    from fastapi.testclient import TestClient

    from cellproof_oracle.app import create_app

    with TestClient(create_app(runtime)) as test_client:
        yield test_client
