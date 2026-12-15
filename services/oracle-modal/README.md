# `oracle-modal` — CellProof LibreOffice Oracle

Turns any valid `.xlsx` into a deterministic oracle for 60–120 test cases and
exposes the frozen HTTP contract from [`specs/02_CONTRACTS.md`](../../specs/02_CONTRACTS.md) §2:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | `ok`, exact `LibreOffice <version>`, `pyunoReady` |
| `POST` | `/inspect` | SHA-256 cache + sheets, dependency graph, formula audit, suggested I/O |
| `POST` | `/evaluate-batch` | Replay every case against LibreOffice; `pyuno` primary, `soffice` fallback |

Everything is local-testable in Phase 1. Nothing is deployed by this module.

---

## Layout

```text
services/oracle-modal/
├── cellproof_oracle/
│   ├── app.py            # FastAPI app (GET /health, POST /inspect, POST /evaluate-batch)
│   ├── inspector.py      # openpyxl static inspector + formula audit + I/O heuristics
│   ├── uno_engine.py     # resident UNO daemon (pyuno) + per-batch evaluation
│   ├── soffice_engine.py # fallback: openpyxl writes cases, soffice --convert-to xlsx
│   ├── runtime.py        # process-wide daemon + libreofficeVersion
│   ├── models.py         # Pydantic mirrors of @cellproof/contracts (camelCase)
│   ├── refs.py           # sheet-qualified CellRef parsing/normalisation
│   ├── cache.py          # /tmp/cellproof_cache/<sha256>.xlsx
│   ├── errors.py         # LibreOffice error code -> Excel error code
│   └── modal_app.py      # @modal.cls(scaledown_window=300) + @modal.enter + @modal.asgi_app
├── tests/                # real LibreOffice integration tests (pyuno AND soffice)
├── pyproject.toml
└── requirements.txt
```

## Local development

```bash
# from services/oracle-modal
../../.venv/bin/uvicorn cellproof_oracle.app:app --reload --port 8000
```

The virtualenv is created with `--system-site-packages` so Debian's `uno`
module (from `python3-uno`) is importable.

### Examples

```bash
curl -s localhost:8000/health

# JSON inspect
base64 -w0 quote.xlsx > /tmp/quote.b64
curl -s localhost:8000/inspect \
  -H 'content-type: application/json' \
  -d "{\"filename\":\"quote.xlsx\",\"workbookBase64\":\"$(cat /tmp/quote.b64)\"}"

# multipart inspect
curl -s localhost:8000/inspect -F file=@quote.xlsx

# evaluate a batch
curl -s localhost:8000/evaluate-batch \
  -H 'content-type: application/json' \
  -d '{
    "workbookHash": "<64 hex from /inspect>",
    "inputMapping": {"value": "Quote!B1", "divisor": "Quote!B2"},
    "outputRefs": {"rounded": "Quote!B7", "ratio": "Quote!B8"},
    "cases": [
      {"caseId": "baseline", "category": "normal", "inputs": {}},
      {"caseId": "round", "category": "boundary",
       "inputs": {"value": {"kind": "number", "value": -2.5}}}
    ]
  }'
```

All `CellRef` values are sheet-qualified (`Quote!B12`, `'Tiered Rates'!A2:C40`).
Every reference emitted by `/inspect` (sheet cells, dependency graph, suggested
I/O and `dependencyRefs`) follows the same rule.

## Caching and errors

* `/inspect` stores raw bytes at `$CELLPROOF_CACHE_DIR/<sha256>.xlsx`
  (default `/tmp/cellproof_cache`).
* `/evaluate-batch` reads that file. If it is missing and `workbookBase64` is
  omitted it returns HTTP `409`:
  ```json
  {"code": "CACHE_MISS_REQUIRES_WORKBOOK", "message": "...", "workbookHash": "..."}
  ```
* A supplied `workbookBase64` whose SHA-256 does not match `workbookHash`
  returns HTTP `400` with `WORKBOOK_HASH_MISMATCH`.
* Invalid references return HTTP `422` with `INVALID_CELL_REF`.

## Engines

### `pyuno` (primary)

* One resident `soffice` daemon per process, started with
  `LC_ALL=C.UTF-8 LANG=C.UTF-8` and an isolated
  `-env:UserInstallation=file:///tmp/lo_profile_<uuid>`, so concurrent
  worktrees/processes never collide.
* The cached workbook is opened **once** per batch (`Hidden`), input cells are
  snapshotted, and every case restores the snapshot, writes typed inputs and
  calls `calculateAll()`.
* Writes follow the frozen spec: `setValue` for numbers, `setString` for
  strings, `setFormula("=TRUE()"/"=FALSE()")` for booleans and
  `clearContents(VALUE|STRING|DATETIME|FORMULA)` for `empty`.
* Reads distinguish `EMPTY`, formula `""` (`FormulaResultType2 == 2`),
  booleans (`NumberFormat.LOGICAL` bit `1024`) and numbers, and map LibreOffice
  error codes (`532 → #DIV/0!`, `32767 → #N/A`, `519/504 → #VALUE!`,
  `524 → #REF!`, `525 → #NAME?`, `502/503 → #NUM!`, `511 → #NULL!`).
* A hung `calculateAll()` trips a per-case timeout, kills the daemon and falls
  back to `soffice`.
* `doc.close(True)` closes without saving; shutdown kills the whole process
  group and removes the isolated profile.

### `soffice` (fallback)

Used when `enginePreference == "soffice"`, when `pyuno` is unavailable, or when
a `pyuno` batch fails/times out. Each case is written into a fresh copy with
`openpyxl`, recalculated by `soffice --headless --convert-to xlsx` with its own
isolated profile, and read back with `openpyxl(data_only=True)`. Empty results
are distinguished from `""` through the serialized `t="str"` cell type. The
response reports `engineUsed: "soffice"` plus `fallbackReason`.

## Tests

Real LibreOffice is required (no mocks):

```bash
# from the repository root
./.venv/bin/pytest -v services/oracle-modal
```

Coverage includes `/health`, JSON + multipart `/inspect`, named ranges
(workbook and sheet scoped), `_xlfn.` stripping, dynamic-array/volatile
classification, quoted sheet names, macro/external-link rejection,
sheet-qualified `CellRef`s everywhere, `ROUND(-2.5, 0) == -3`, `#DIV/0!`,
`#N/A`, `#NUM!`, `#NAME?`, `#VALUE!`, booleans, `empty` vs `0` vs `""`,
`intermediatesByCaseId`, HTTP `409` cache miss, explicit and automatic
`soffice` fallback.

## Modal deployment (Phase 2 — not run in Phase 1)

`modal_app.py` builds:

```python
modal.Image.from_registry("debian:trixie-slim", add_python="3.11")
    .apt_install("libreoffice-calc", "libreoffice-script-provider-python",
                 "python3-uno", "fonts-liberation", "fonts-dejavu-core")
    .pip_install("openpyxl", "fastapi", "uvicorn[standard]",
                 "python-multipart", "pydantic")
```

with `@app.cls(image=image, scaledown_window=300)`, `@modal.enter()` starting
the UNO daemon and capturing `soffice --version` once, and
`@modal.asgi_app()` serving the FastAPI app. Deploy from this directory with
`modal deploy cellproof_oracle/modal_app.py` (during judging, set
`min_containers=1` to remove cold starts).
