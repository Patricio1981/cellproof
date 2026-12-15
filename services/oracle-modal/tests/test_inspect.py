from __future__ import annotations

import base64
import io
import re

import openpyxl
from openpyxl.workbook.defined_name import DefinedName

CELL_REF_RE = re.compile(r"^[\s\S]+![\s\S]+$")


def _inspect_json(client, data: bytes, filename: str = "quote.xlsx"):
    return client.post(
        "/inspect",
        json={"filename": filename, "workbookBase64": base64.b64encode(data).decode("ascii")},
    )


def test_inspect_json_contract(client, workbook_bytes, workbook_hash):
    response = _inspect_json(client, workbook_bytes)
    assert response.status_code == 200, response.text
    payload = response.json()

    assert payload["workbookHash"] == workbook_hash
    assert payload["filename"] == "quote.xlsx"
    assert payload["inspectLatencyMs"] >= 0

    sheet_names = [sheet["name"] for sheet in payload["sheets"]]
    assert sheet_names == ["Calc"]

    # Every emitted reference is sheet-qualified.
    for sheet in payload["sheets"]:
        for cell in sheet["cells"]:
            assert CELL_REF_RE.match(cell["ref"]), cell["ref"]
    for key, deps in payload["dependencyGraph"].items():
        assert CELL_REF_RE.match(key), key
        for dep in deps:
            assert CELL_REF_RE.match(dep), dep

    # Direct upstream cells and range preservation.
    assert payload["dependencyGraph"]["Calc!B7"] == ["Calc!B1"]
    assert "Calc!B3" in payload["dependencyGraph"]["Calc!B9"]
    assert "Calc!D2:E4" in payload["dependencyGraph"]["Calc!B9"]

    # Workbook-level named range resolved into a sheet-qualified reference.
    assert payload["dependencyGraph"]["Calc!B18"] == ["Calc!B1"]


def test_inspect_formula_audit_strips_ooxml_prefix(client, workbook_bytes):
    payload = _inspect_json(client, workbook_bytes).json()
    audit = payload["formulaAudit"]

    assert "CONCAT" in audit["whitelistedFunctions"]
    assert "CONCATENATE" in audit["whitelistedFunctions"]
    assert "ROUND" in audit["whitelistedFunctions"]
    assert "VLOOKUP" in audit["whitelistedFunctions"]
    assert "NOSUCHFUNCTION" in audit["bestEffortFunctions"]

    all_functions = (
        audit["whitelistedFunctions"]
        + audit["bestEffortFunctions"]
        + audit["volatileFunctions"]
        + audit["blockedFunctions"]
    )
    assert not any("XLFN" in name.upper() for name in all_functions)

    assert audit["hasMacros"] is False
    assert audit["hasExternalLinks"] is False
    assert audit["blockingReasons"] == []
    assert audit["volatileFunctions"] == []
    assert audit["blockedFunctions"] == []


def test_inspect_suggests_inputs_and_outputs(client, workbook_bytes):
    payload = _inspect_json(client, workbook_bytes).json()
    inputs = {item["cellRef"]: item for item in payload["suggestedInputs"]}
    outputs = {item["cellRef"]: item for item in payload["suggestedOutputs"]}

    for ref in ("Calc!B1", "Calc!B2", "Calc!B3", "Calc!B5", "Calc!B22"):
        assert ref in inputs, (ref, sorted(inputs))

    assert inputs["Calc!B1"]["valueType"] == "number"
    assert inputs["Calc!B1"]["label"] == "Value"
    assert inputs["Calc!B3"]["valueType"] == "string"
    assert inputs["Calc!B5"]["defaultValue"] == {"kind": "empty"}
    assert inputs["Calc!B22"]["valueType"] == "enum"
    assert inputs["Calc!B22"]["enumOptions"] == ["Red", "Green", "Blue"]

    # Lookup-table cells are not business inputs.
    assert "Calc!D2" not in inputs
    assert "Calc!E2" not in inputs

    for ref in ("Calc!B7", "Calc!B8", "Calc!B9", "Calc!B12", "Calc!B18"):
        assert ref in outputs, (ref, sorted(outputs))

    for item in payload["suggestedInputs"]:
        assert CELL_REF_RE.match(item["cellRef"])
    for item in payload["suggestedOutputs"]:
        assert CELL_REF_RE.match(item["cellRef"])
        for dep in item["dependencyRefs"]:
            assert CELL_REF_RE.match(dep), dep


def test_inspect_accepts_multipart_upload(client, workbook_bytes, workbook_hash):
    response = client.post(
        "/inspect",
        files={
            "file": (
                "quote.xlsx",
                workbook_bytes,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["workbookHash"] == workbook_hash
    assert payload["filename"] == "quote.xlsx"


def test_inspect_rejects_macros(client, workbook_bytes):
    response = _inspect_json(client, workbook_bytes, filename="macro_workbook.xlsm")
    assert response.status_code == 200, response.text
    audit = response.json()["formulaAudit"]
    assert audit["hasMacros"] is True
    assert audit["blockingReasons"]


def test_inspect_rejects_external_links(client, external_link_workbook_bytes):
    response = _inspect_json(client, external_link_workbook_bytes, filename="linked.xlsx")
    assert response.status_code == 200, response.text
    audit = response.json()["formulaAudit"]
    assert audit["hasExternalLinks"] is True
    assert audit["blockingReasons"]


def test_inspect_rejects_invalid_payloads(client):
    assert client.post("/inspect", json={"filename": "x.xlsx"}).status_code == 422
    assert client.post("/inspect", content=b"not a workbook").status_code == 400
    bad_base64 = client.post(
        "/inspect", json={"filename": "x.xlsx", "workbookBase64": "not-base64!!"}
    )
    assert bad_base64.status_code == 422
    invalid_zip = client.post(
        "/inspect",
        json={"filename": "x.xlsx", "workbookBase64": base64.b64encode(b"nope").decode()},
    )
    assert invalid_zip.status_code == 422
    assert invalid_zip.json()["detail"]["code"] == "INVALID_WORKBOOK"


def test_inspect_is_deterministic(client, workbook_bytes):
    first = _inspect_json(client, workbook_bytes).json()
    second = _inspect_json(client, workbook_bytes).json()
    assert first["workbookHash"] == second["workbookHash"]
    assert first["dependencyGraph"] == second["dependencyGraph"]
    assert first["formulaAudit"] == second["formulaAudit"]


def test_inspect_classifies_dynamic_arrays_and_volatiles(client):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Arrays"
    ws["A1"] = 1
    ws["A2"] = 2
    ws["A3"] = 3
    ws["B1"] = "=SEQUENCE(3)"
    ws["B2"] = "=_xlfn._xlws.FILTER(A1:A3,A1:A3>1)"
    ws["B3"] = "=TODAY()"
    ws["B4"] = "=NOW()"
    ws["B5"] = "=RAND()"
    buffer = io.BytesIO()
    wb.save(buffer)

    audit = _inspect_json(client, buffer.getvalue(), "arrays.xlsx").json()["formulaAudit"]
    assert {"SEQUENCE", "FILTER"} <= set(audit["bestEffortFunctions"])
    assert {"TODAY", "NOW", "RAND"} <= set(audit["volatileFunctions"])
    assert not any("XLFN" in name.upper() for name in audit["bestEffortFunctions"])
    assert any("spill" in warning.lower() for warning in audit["warnings"])
    assert any("Volatile" in warning for warning in audit["warnings"])


def test_inspect_quotes_sheet_names_and_resolves_sheet_level_names(client):
    wb = openpyxl.Workbook()
    quote = wb.active
    quote.title = "Quote"
    rates = wb.create_sheet("Tiered Rates")
    rates["A1"] = 1
    rates["A2"] = 2
    quote["A1"] = "Rate"
    quote["B1"] = "='Tiered Rates'!A1"
    quote["A2"] = "Sum"
    quote["B2"] = "=SUM('Tiered Rates'!A1:A2)"
    quote["A3"] = "Local"
    quote["B3"] = "=LocalRate*2"
    rates.defined_names["LocalRate"] = DefinedName(
        "LocalRate", attr_text="'Tiered Rates'!$A$1"
    )
    buffer = io.BytesIO()
    wb.save(buffer)

    payload = _inspect_json(client, buffer.getvalue(), "quoted.xlsx").json()
    graph = payload["dependencyGraph"]
    assert graph["Quote!B1"] == ["'Tiered Rates'!A1"]
    assert graph["Quote!B2"] == ["'Tiered Rates'!A1:A2"]
    # Sheet-scoped defined name resolved from a formula on another sheet.
    assert graph["Quote!B3"] == ["'Tiered Rates'!A1"]
    for key, deps in graph.items():
        assert CELL_REF_RE.match(key), key
        for dep in deps:
            assert CELL_REF_RE.match(dep), dep
