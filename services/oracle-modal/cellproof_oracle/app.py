"""FastAPI surface for ``oracle-modal`` (GET /health, POST /inspect, POST /evaluate-batch)."""

from __future__ import annotations

import base64
import binascii
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from . import cache, soffice_engine
from .inspector import InvalidWorkbookError, inspect_workbook
from .models import (
    EvaluateBatchRequest,
    EvaluateBatchResponse,
    InspectResponse,
    OracleHealthResponse,
    OracleInspectJsonRequest,
)
from .refs import InvalidCellRef, make_ref, split_cell_ref
from .runtime import OracleRuntime, get_runtime

CACHE_MISS_CODE = "CACHE_MISS_REQUIRES_WORKBOOK"


def _decode_base64(payload: str) -> bytes:
    text = payload.strip()
    if text.startswith("data:") and "," in text:
        text = text.split(",", 1)[1]
    text = "".join(text.split())
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_BASE64", "message": "workbookBase64 is not valid base64"},
        ) from exc


def _normalize_ref(ref: str) -> str:
    try:
        sheet, coord = split_cell_ref(ref)
    except InvalidCellRef as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_CELL_REF", "message": str(exc)},
        ) from exc
    return make_ref(sheet, coord)


def _normalize_mapping(mapping: Dict[str, str]) -> Dict[str, str]:
    return {key: _normalize_ref(value) for key, value in mapping.items()}


def _error_response(status_code: int, code: str, message: str, **extra: Any) -> JSONResponse:
    payload: Dict[str, Any] = {"code": code, "message": message}
    payload.update(extra)
    return JSONResponse(status_code=status_code, content=payload)


def create_app(runtime: Optional[OracleRuntime] = None) -> FastAPI:
    oracle = runtime or get_runtime()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        oracle.startup()
        try:
            yield
        finally:
            oracle.shutdown()

    app = FastAPI(
        title="CellProof Oracle (LibreOffice)",
        version="0.1.0",
        lifespan=lifespan,
    )

    @app.get("/health", response_model=OracleHealthResponse, response_model_exclude_none=True)
    def health() -> OracleHealthResponse:
        return OracleHealthResponse(
            ok=True,
            libreofficeVersion=oracle.refresh_version(),
            pyunoReady=oracle.pyuno_ready,
        )

    @app.post(
        "/inspect",
        response_model=InspectResponse,
        response_model_exclude_none=True,
    )
    async def inspect(request: Request):
        content_type = (request.headers.get("content-type") or "").lower()

        if content_type.startswith("multipart/form-data"):
            form = await request.form()
            upload = form.get("file")
            if upload is None or isinstance(upload, str):
                raise HTTPException(
                    status_code=422,
                    detail={"code": "MISSING_FILE", "message": "Expected a 'file' upload"},
                )
            data = await upload.read()
            filename = upload.filename or "workbook.xlsx"
        else:
            try:
                payload = await request.json()
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(
                    status_code=400,
                    detail={"code": "INVALID_JSON", "message": "Request body is not valid JSON"},
                ) from exc
            try:
                parsed = OracleInspectJsonRequest.model_validate(payload)
            except ValidationError as exc:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "INVALID_INSPECT_REQUEST", "message": str(exc)},
                ) from exc
            data = _decode_base64(parsed.workbookBase64)
            filename = parsed.filename

        try:
            return inspect_workbook(data, filename)
        except InvalidWorkbookError as exc:
            raise HTTPException(
                status_code=422,
                detail={"code": "INVALID_WORKBOOK", "message": str(exc)},
            ) from exc

    @app.post(
        "/evaluate-batch",
        response_model=EvaluateBatchResponse,
        response_model_exclude_none=True,
    )
    def evaluate_batch(request: EvaluateBatchRequest):
        input_mapping = _normalize_mapping(request.inputMapping)
        output_refs = _normalize_mapping(request.outputRefs)
        intermediate_refs = [
            _normalize_ref(ref) for ref in (request.intermediateRefs or [])
        ]

        workbook_path = cache.lookup(request.workbookHash)
        cache_hit = workbook_path is not None
        if workbook_path is None:
            if not request.workbookBase64:
                return _error_response(
                    409,
                    CACHE_MISS_CODE,
                    "Workbook is not cached. Resend workbookBase64 (or call /inspect first).",
                    workbookHash=request.workbookHash,
                )
            data = _decode_base64(request.workbookBase64)
            actual_hash = cache.sha256_hex(data)
            if actual_hash != request.workbookHash.lower():
                return _error_response(
                    400,
                    "WORKBOOK_HASH_MISMATCH",
                    "workbookBase64 does not match workbookHash.",
                    workbookHash=request.workbookHash,
                    actualHash=actual_hash,
                )
            workbook_path = cache.store(data, request.workbookHash)

        cases: List[Dict[str, Any]] = [
            {
                "caseId": case.caseId,
                "category": case.category,
                "inputs": {key: value.model_dump() for key, value in case.inputs.items()},
            }
            for case in request.cases
        ]

        started = time.perf_counter()
        engine_used: str
        fallback_reason: Optional[str] = None

        def _run_soffice(reason: str):
            return (
                "soffice",
                reason,
                soffice_engine.evaluate_batch(
                    workbook_path,
                    input_mapping,
                    output_refs,
                    cases,
                    intermediate_refs=intermediate_refs,
                    capture_intermediates_for_case_ids=request.captureIntermediatesForCaseIds,
                ),
            )

        try:
            if request.enginePreference == "soffice":
                engine_used, fallback_reason, (results, intermediates) = _run_soffice(
                    "enginePreference=soffice"
                )
            elif not oracle.pyuno_ready:
                engine_used, fallback_reason, (results, intermediates) = _run_soffice(
                    "pyuno_unavailable"
                )
            else:
                try:
                    results, intermediates = oracle.uno_engine.evaluate_batch(
                        workbook_path,
                        input_mapping,
                        output_refs,
                        cases,
                        intermediate_refs=intermediate_refs,
                        capture_intermediates_for_case_ids=request.captureIntermediatesForCaseIds,
                    )
                    engine_used = "pyuno"
                except Exception as exc:  # noqa: BLE001
                    engine_used, fallback_reason, (results, intermediates) = _run_soffice(
                        f"pyuno_failed: {type(exc).__name__}: {exc}"
                    )
        except soffice_engine.SofficeUnavailable as exc:
            return _error_response(500, "ORACLE_EVALUATION_FAILED", str(exc))
        except Exception as exc:  # noqa: BLE001
            return _error_response(
                500,
                "ORACLE_EVALUATION_FAILED",
                f"{type(exc).__name__}: {exc}",
            )

        total_latency_ms = (time.perf_counter() - started) * 1000.0
        per_case_avg_ms = total_latency_ms / len(cases) if cases else 0.0

        return EvaluateBatchResponse(
            engineUsed=engine_used,  # type: ignore[arg-type]
            libreofficeVersion=oracle.refresh_version(),
            fallbackReason=fallback_reason,
            cacheHit=cache_hit,
            totalLatencyMs=round(total_latency_ms, 3),
            perCaseAvgMs=round(per_case_avg_ms, 3),
            results=results,
            intermediatesByCaseId=intermediates,
        )

    return app


app = create_app()


__all__ = ["app", "create_app"]
