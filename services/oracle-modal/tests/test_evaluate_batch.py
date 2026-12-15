from __future__ import annotations

import base64
import hashlib
import uuid

import pytest

INPUT_MAPPING = {
    "value": "Calc!B1",
    "divisor": "Calc!B2",
    "item": "Calc!B3",
    "flag": "Calc!B4",
    "optional": "Calc!B5",
    "color": "Calc!B22",
}

OUTPUT_REFS = {
    "rounded": "Calc!B7",
    "ratio": "Calc!B8",
    "lookup": "Calc!B9",
    "overflow": "Calc!B10",
    "badname": "Calc!B11",
    "flagout": "Calc!B12",
    "textout": "Calc!B13",
    "isblank": "Calc!B14",
    "emptyref": "Calc!B15",
    "emptystr": "Calc!B16",
    "named": "Calc!B18",
    "badvalue": "Calc!B20",
    "concat": "Calc!B21",
    "colorcheck": "Calc!B23",
    "emptycell": "Calc!H10",
}

INTERMEDIATE_REFS = ["Calc!B7", "Calc!B12", "Calc!B15"]


def _ensure_cached(client, data: bytes, filename: str = "quote.xlsx") -> str:
    response = client.post(
        "/inspect",
        json={"filename": filename, "workbookBase64": base64.b64encode(data).decode("ascii")},
    )
    assert response.status_code == 200, response.text
    return response.json()["workbookHash"]


def _case(case_id: str, category: str = "normal", **inputs):
    return {"caseId": case_id, "category": category, "inputs": inputs}


def _number(value: float) -> dict:
    return {"kind": "number", "value": value}


def _string(value: str) -> dict:
    return {"kind": "string", "value": value}


def _evaluate(client, workbook_hash: str, cases, **overrides):
    body = {
        "workbookHash": workbook_hash,
        "inputMapping": INPUT_MAPPING,
        "outputRefs": OUTPUT_REFS,
        "cases": cases,
    }
    body.update(overrides)
    return client.post("/evaluate-batch", json=body)


def _by_case(payload) -> dict:
    return {item["caseId"]: item["outputs"] for item in payload["results"]}


def test_round_half_away_from_zero_matches_libreoffice(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [_case("baseline"), _case("round_negative_half", "boundary", value=_number(-2.5))],
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["engineUsed"] == "pyuno"
    assert payload["libreofficeVersion"].startswith("LibreOffice ")
    assert payload["cacheHit"] is True
    assert payload["totalLatencyMs"] >= 0
    assert payload["perCaseAvgMs"] >= 0

    outputs = _by_case(payload)
    assert outputs["baseline"]["rounded"] == {"kind": "number", "value": 10.0}
    # LibreOffice/Excel round halves away from zero: ROUND(-2.5, 0) == -3.
    assert outputs["round_negative_half"]["rounded"] == {"kind": "number", "value": -3.0}
    assert outputs["round_negative_half"]["flagout"] == {"kind": "boolean", "value": False}


def test_error_mapping(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [
            _case("baseline"),
            _case("div_zero", "invalid", divisor=_number(0)),
            _case("lookup_miss", "invalid", item=_string("__NON_EXISTENT__")),
        ],
    )
    assert response.status_code == 200, response.text
    outputs = _by_case(response.json())

    baseline = outputs["baseline"]
    assert baseline["overflow"] == {"kind": "error", "code": "#NUM!"}
    assert baseline["badname"] == {"kind": "error", "code": "#NAME?"}
    assert baseline["badvalue"] == {"kind": "error", "code": "#VALUE!"}
    assert outputs["div_zero"]["ratio"] == {"kind": "error", "code": "#DIV/0!"}
    assert outputs["lookup_miss"]["lookup"] == {"kind": "error", "code": "#N/A"}


def test_lookup_is_case_insensitive(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [_case("lookup_hit", item=_string("B"))],
    )
    assert response.status_code == 200, response.text
    outputs = _by_case(response.json())["lookup_hit"]
    assert outputs["lookup"] == {"kind": "number", "value": 2.0}
    assert outputs["textout"] == {"kind": "string", "value": "B"}


def test_booleans_strings_and_named_ranges(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [
            _case("positive", value=_number(5)),
            _case("negative", value=_number(-5)),
            _case("text", item=_string("beta")),
            _case("enum_miss", color=_string("Purple")),
        ],
    )
    assert response.status_code == 200, response.text
    outputs = _by_case(response.json())

    assert outputs["positive"]["flagout"] == {"kind": "boolean", "value": True}
    assert outputs["negative"]["flagout"] == {"kind": "boolean", "value": False}
    assert outputs["positive"]["named"] == {"kind": "number", "value": 10.0}
    assert outputs["text"]["textout"] == {"kind": "string", "value": "beta"}
    assert outputs["text"]["concat"] == {"kind": "string", "value": "beta-beta"}
    assert outputs["enum_miss"]["colorcheck"] == {"kind": "number", "value": 0.0}


def test_empty_zero_and_empty_string_are_distinct(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [_case("baseline"), _case("zero", "boundary", optional=_number(0))],
    )
    assert response.status_code == 200, response.text
    outputs = _by_case(response.json())

    empty_case = outputs["baseline"]
    assert empty_case["emptycell"] == {"kind": "empty"}
    assert empty_case["emptyref"] == {"kind": "number", "value": 0.0}
    assert empty_case["emptystr"] == {"kind": "string", "value": ""}
    assert empty_case["isblank"] == {"kind": "string", "value": "BLANK"}

    zero_case = outputs["zero"]
    assert zero_case["emptyref"] == {"kind": "number", "value": 0.0}
    assert zero_case["emptystr"] == {"kind": "number", "value": 0.0}
    assert zero_case["isblank"] == {"kind": "string", "value": "NOT_BLANK"}


def test_intermediates_are_captured_only_for_requested_cases(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [_case("baseline"), _case("round", value=_number(-2.5))],
        intermediateRefs=INTERMEDIATE_REFS,
        captureIntermediatesForCaseIds=["baseline"],
    )
    assert response.status_code == 200, response.text
    payload = response.json()

    intermediates = payload["intermediatesByCaseId"]
    assert set(intermediates) == {"baseline"}
    baseline = intermediates["baseline"]
    assert baseline["Calc!B7"] == {"kind": "number", "value": 10.0}
    assert baseline["Calc!B12"] == {"kind": "boolean", "value": True}
    assert baseline["Calc!B15"] == {"kind": "number", "value": 0.0}


def test_cache_miss_requires_workbook(client):
    missing_hash = uuid.uuid4().hex + uuid.uuid4().hex
    assert len(missing_hash) == 64
    response = _evaluate(client, missing_hash, [_case("baseline")])
    assert response.status_code == 409, response.text
    payload = response.json()
    assert payload["code"] == "CACHE_MISS_REQUIRES_WORKBOOK"
    assert payload["workbookHash"] == missing_hash


def test_cache_miss_with_workbook_base64(client, workbook_bytes, cache_dir):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    cached_path = cache_dir / f"{workbook_hash}.xlsx"
    assert cached_path.is_file()
    cached_path.unlink()

    response = _evaluate(
        client,
        workbook_hash,
        [_case("baseline")],
        workbookBase64=base64.b64encode(workbook_bytes).decode("ascii"),
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["cacheHit"] is False
    assert payload["results"][0]["outputs"]["rounded"] == {"kind": "number", "value": 10.0}
    assert cached_path.is_file()


def test_workbook_hash_mismatch_is_rejected(client, workbook_bytes):
    wrong_hash = hashlib.sha256(b"different bytes").hexdigest()
    response = _evaluate(
        client,
        wrong_hash,
        [_case("baseline")],
        workbookBase64=base64.b64encode(workbook_bytes).decode("ascii"),
    )
    assert response.status_code == 400, response.text
    assert response.json()["code"] == "WORKBOOK_HASH_MISMATCH"


def test_soffice_fallback_engine_preference(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [
            _case("baseline"),
            _case("round", "boundary", value=_number(-2.5)),
            _case("div_zero", "invalid", divisor=_number(0)),
            _case("zero", "boundary", optional=_number(0)),
        ],
        enginePreference="soffice",
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["engineUsed"] == "soffice"
    assert payload["fallbackReason"] == "enginePreference=soffice"
    assert payload["libreofficeVersion"].startswith("LibreOffice ")

    outputs = _by_case(payload)
    assert outputs["round"]["rounded"] == {"kind": "number", "value": -3.0}
    assert outputs["div_zero"]["ratio"] == {"kind": "error", "code": "#DIV/0!"}
    assert outputs["baseline"]["overflow"] == {"kind": "error", "code": "#NUM!"}
    assert outputs["baseline"]["badname"] == {"kind": "error", "code": "#NAME?"}
    assert outputs["baseline"]["badvalue"] == {"kind": "error", "code": "#VALUE!"}
    assert outputs["baseline"]["emptystr"] == {"kind": "string", "value": ""}
    assert outputs["baseline"]["emptycell"] == {"kind": "empty"}
    assert outputs["zero"]["emptystr"] == {"kind": "number", "value": 0.0}


def test_soffice_fallback_captures_intermediates(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(
        client,
        workbook_hash,
        [_case("baseline")],
        enginePreference="soffice",
        intermediateRefs=INTERMEDIATE_REFS,
        captureIntermediatesForCaseIds=["baseline"],
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["engineUsed"] == "soffice"
    assert payload["intermediatesByCaseId"]["baseline"]["Calc!B7"] == {
        "kind": "number",
        "value": 10.0,
    }


def test_automatic_fallback_when_pyuno_fails(client, workbook_bytes, runtime, monkeypatch):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    assert runtime.pyuno_ready is True

    def boom(*args, **kwargs):
        raise RuntimeError("simulated pyuno crash")

    monkeypatch.setattr(runtime.uno_engine, "evaluate_batch", boom)

    response = _evaluate(
        client,
        workbook_hash,
        [_case("round", "boundary", value=_number(-2.5))],
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["engineUsed"] == "soffice"
    assert payload["fallbackReason"].startswith("pyuno_failed:")
    assert payload["results"][0]["outputs"]["rounded"] == {"kind": "number", "value": -3.0}


def test_result_contract_shape(client, workbook_bytes):
    workbook_hash = _ensure_cached(client, workbook_bytes)
    response = _evaluate(client, workbook_hash, [_case("baseline")])
    assert response.status_code == 200, response.text
    payload = response.json()

    assert set(payload) >= {
        "engineUsed",
        "libreofficeVersion",
        "cacheHit",
        "totalLatencyMs",
        "perCaseAvgMs",
        "results",
    }
    result = payload["results"][0]
    assert result["caseId"] == "baseline"
    assert set(result["outputs"]) == set(OUTPUT_REFS)
    for cell_value in result["outputs"].values():
        assert "kind" in cell_value
        if cell_value["kind"] in ("number", "string", "boolean"):
            assert "value" in cell_value
        if cell_value["kind"] == "error":
            assert cell_value["code"].startswith("#")
