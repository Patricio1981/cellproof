#!/usr/bin/env python3
"""Static, dependency-free .xlsx inspector used to audit benchmark workbooks.

This is NOT the CellProof oracle. It only reads the OOXML package with the Python
standard library to answer the questions the benchmark manifest needs before
`oracle-modal` exists:

  * sheet names and used ranges
  * which cells hold formulas, and which functions those formulas call
  * a best-effort dependency graph (direct upstream cell refs)
  * macro / external-link presence
  * simple heuristic input/output candidates (formula cells that depend on
    constants vs. cells that nothing else references)

Usage:
  python3 scripts/static_inspect.py workbooks/foo.xlsx [--json out.json]

Exit code 0 on success, 1 on an unreadable package. Every derived field is
labelled as static analysis, never as LibreOffice evaluation.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"

FUNC_RE = re.compile(r"(?<![A-Za-z0-9_.'])(?:_xlfn\.|_xlws\.)?([A-Z][A-Z0-9._]*)\s*\(")
REF_RE = re.compile(r"(?<![A-Za-z0-9_.'])(\$?[A-Z]{1,3}\$?\d+)(?![0-9A-Za-z_])")


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def strip_ns(root: ET.Element) -> ET.Element:
    for el in root.iter():
        if "}" in el.tag:
            el.tag = el.tag.rsplit("}", 1)[-1]
        for key in list(el.attrib):
            if "}" in key:
                el.attrib[key.rsplit("}", 1)[-1]] = el.attrib.pop(key)
    return root


def col_to_num(col: str) -> int:
    n = 0
    for ch in col:
        n = n * 26 + (ord(ch) - 64)
    return n


def num_to_col(n: int) -> str:
    out = ""
    while n:
        n, rem = divmod(n - 1, 26)
        out = chr(65 + rem) + out
    return out


def split_ref(ref: str) -> tuple[str, int]:
    m = re.fullmatch(r"([A-Z]{1,3})(\d+)", ref)
    if not m:
        raise ValueError(f"bad cell ref {ref!r}")
    return m.group(1), int(m.group(2))


def load_shared_strings(zf: zipfile.ZipFile) -> list[str]:
    try:
        root = strip_ns(ET.fromstring(zf.read("xl/sharedStrings.xml")))
    except KeyError:
        return []
    strings: list[str] = []
    for si in root.findall("si"):
        parts = [t.text or "" for t in si.iter("t")]
        strings.append("".join(parts))
    return strings


def sheet_paths(zf: zipfile.ZipFile) -> list[tuple[str, str]]:
    workbook = strip_ns(ET.fromstring(zf.read("xl/workbook.xml")))
    rels = strip_ns(ET.fromstring(zf.read("xl/_rels/workbook.xml.rels")))
    rel_target = {r.attrib["Id"]: r.attrib["Target"] for r in rels if local(r.tag) == "Relationship"}
    sheets: list[tuple[str, str]] = []
    for sheet in workbook.iter("sheet"):
        rid = sheet.attrib.get("id") or sheet.attrib.get("r:id")
        target = rel_target.get(rid, "")
        target = target.lstrip("/")
        if not target.startswith("xl/"):
            target = f"xl/{target}"
        sheets.append((sheet.attrib.get("name", "?"), target))
    return sheets


def parse_sheet(zf: zipfile.ZipFile, path: str, shared: list[str]) -> dict:
    root = strip_ns(ET.fromstring(zf.read(path)))
    dimension = root.find("dimension")
    cells: dict[str, dict] = {}
    formulas: dict[str, str] = {}
    for c in root.iter("c"):
        ref = c.attrib.get("r")
        if not ref:
            continue
        cell_type = c.attrib.get("t", "n")
        formula_el = c.find("f")
        value_el = c.find("v")
        inline_el = c.find("is")
        formula = formula_el.text if formula_el is not None else None
        raw = value_el.text if value_el is not None else None
        value: object = None
        if formula is not None:
            formulas[ref] = formula
            value = raw
        elif cell_type == "s" and raw is not None:
            idx = int(raw)
            value = shared[idx] if 0 <= idx < len(shared) else None
        elif cell_type in ("str",):
            value = raw
        elif cell_type == "b":
            value = raw == "1"
        elif cell_type == "inlineStr" and inline_el is not None:
            value = "".join(t.text or "" for t in inline_el.iter("t"))
        elif raw is not None:
            try:
                value = float(raw) if any(ch in raw for ch in ".eE") else int(raw)
            except ValueError:
                value = raw
        cells[ref] = {
            "type": cell_type,
            "formula": formula,
            "value": value,
            "style": c.attrib.get("s"),
        }
    return {
        "dimension": dimension.attrib.get("ref") if dimension is not None else None,
        "cells": cells,
        "formulas": formulas,
    }


def functions_in(formula: str) -> list[str]:
    found = []
    for m in FUNC_RE.finditer(formula):
        name = m.group(1)
        # Drop things that are actually cell refs or boolean literals.
        if name in {"TRUE", "FALSE"}:
            continue
        found.append(name)
    return sorted(set(found))


def refs_in(formula: str) -> list[str]:
    # Remove sheet-qualified names first so the cell part is still captured.
    refs = []
    for m in REF_RE.finditer(formula):
        ref = m.group(1).replace("$", "")
        if re.fullmatch(r"[A-Z]{1,3}\d+", ref):
            refs.append(ref)
    return sorted(set(refs))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook")
    parser.add_argument("--json", dest="json_path")
    args = parser.parse_args()

    path = Path(args.workbook)
    try:
        zf = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as exc:
        print(f"ERROR: cannot open {path}: {exc}", file=sys.stderr)
        return 1

    names = zf.namelist()
    has_macros = any(n.endswith("vbaProject.bin") or n.endswith(".bin") for n in names)
    external_links = sorted(n for n in names if "externalLink" in n)
    shared = load_shared_strings(zf)

    report = {
        "filename": path.name,
        "staticAnalysisOnly": True,
        "oracleEvaluated": False,
        "hasMacros": has_macros,
        "externalLinks": external_links,
        "sheets": [],
        "formulaFunctions": [],
        "formulaCount": 0,
        "dependencyGraph": {},
    }
    all_functions: set[str] = set()
    all_refs: set[str] = set()

    for name, sheet_path in sheet_paths(zf):
        try:
            parsed = parse_sheet(zf, sheet_path, shared)
        except KeyError:
            continue
        formulas = parsed["formulas"]
        for ref, formula in formulas.items():
            all_functions.update(functions_in(formula))
            all_refs.update(refs_in(formula))
            report["dependencyGraph"][f"{name}!{ref}"] = [f"{name}!{r}" for r in refs_in(formula)]
        report["formulaCount"] += len(formulas)
        report["sheets"].append(
            {
                "name": name,
                "dimension": parsed["dimension"],
                "formulaCells": len(formulas),
                "nonEmptyCells": len(parsed["cells"]),
                "cells": parsed["cells"],
            }
        )

    # Heuristic I/O: constants referenced by formulas are inputs; formula cells
    # that no formula references are outputs. This is only a starting point for
    # the human audit, not an oracle decision.
    referenced: set[str] = set()
    for refs in report["dependencyGraph"].values():
        referenced.update(refs)
    inputs: list[str] = []
    outputs: list[str] = []
    for sheet in report["sheets"]:
        for ref, cell in sheet["cells"].items():
            qualified = f"{sheet['name']}!{ref}"
            if cell["formula"] is None and cell["value"] not in (None, "") and qualified in referenced:
                inputs.append(qualified)
            if cell["formula"] is not None and qualified not in referenced:
                outputs.append(qualified)
    report["heuristicInputs"] = inputs
    report["heuristicOutputs"] = outputs
    report["formulaFunctions"] = sorted(all_functions)
    report["referencedCells"] = sorted(all_refs)

    payload = json.dumps(report, indent=2, ensure_ascii=False)
    if args.json_path:
        Path(args.json_path).write_text(payload + "\n", encoding="utf-8")
    print(payload)
    return 0


if __name__ == "__main__":
    sys.exit(main())
