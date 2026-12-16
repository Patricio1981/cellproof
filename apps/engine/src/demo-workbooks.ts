/**
 * Resolves demo workbooks (`{ demoWorkbookId }`) through `<BENCHMARKS_DIR>/manifest.json`.
 *
 * The manifest is owned by `benchmarks/`; this reader tolerates an array or an object with a
 * `workbooks` / `entries` / `items` array, entries carrying `id` + `filename` (and optionally
 * `path`). Files are looked up under `<BENCHMARKS_DIR>/workbooks/` then `<BENCHMARKS_DIR>/`,
 * and never outside `BENCHMARKS_DIR`.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface DemoWorkbook {
  id: string;
  filename: string;
  path: string;
  /** Manifest-pinned input refs (curated /inspect), or null when the manifest pins none. */
  inputRefs: string[] | null;
  /** Manifest-pinned output refs (curated /inspect), or null when the manifest pins none. */
  outputRefs: string[] | null;
}

interface ManifestEntry {
  id?: unknown;
  filename?: unknown;
  path?: unknown;
  file?: unknown;
  input_refs?: unknown;
  output_refs?: unknown;
}

/** `["Quote!B4", …]` or null when the field is absent / not a string array. */
function refList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.every((v) => typeof v === "string" && v.trim() !== "") ? (value as string[]) : null;
}

function insideDir(dir: string, p: string): boolean {
  const rel = relative(dir, p);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export async function readManifestEntries(benchmarksDir: string): Promise<ManifestEntry[]> {
  const manifestPath = join(benchmarksDir, "manifest.json");
  if (!existsSync(manifestPath)) return [];
  const json = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  if (Array.isArray(json)) return json as ManifestEntry[];
  if (json && typeof json === "object") {
    for (const key of ["workbooks", "entries", "items"]) {
      const v = (json as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v as ManifestEntry[];
    }
  }
  return [];
}

export async function resolveDemoWorkbook(benchmarksDir: string, demoWorkbookId: string): Promise<DemoWorkbook | null> {
  const dir = resolve(benchmarksDir);
  const entries = await readManifestEntries(dir);
  const entry = entries.find((e) => e.id === demoWorkbookId);
  if (!entry) return null;
  const filename = typeof entry.filename === "string" ? entry.filename : typeof entry.file === "string" ? entry.file : null;
  const explicit = typeof entry.path === "string" ? entry.path : null;
  const candidates = [
    explicit ? resolve(dir, explicit) : null,
    filename ? resolve(dir, "workbooks", filename) : null,
    filename ? resolve(dir, filename) : null,
  ].filter((p): p is string => p !== null && insideDir(dir, p));
  const found = candidates.find((p) => existsSync(p));
  if (!found) return null;
  return {
    id: demoWorkbookId,
    filename: filename ?? found.split(/[\\/]/).pop()!,
    path: found,
    inputRefs: refList(entry.input_refs),
    outputRefs: refList(entry.output_refs),
  };
}
