/**
 * Benchmark manifest types and validation.
 *
 * The manifest is the audited source of truth for workbook provenance and the
 * I/O refs the benchmark pins. It is validated strictly so a typo can never
 * silently turn into a benchmark number.
 */
import { z } from "zod";
import { CellRefSchema, WorkbookOriginSchema } from "@cellproof/contracts";

export const ManifestAuditSchema = z
  .object({
    staticInspectAt: z.string().min(1),
    oracleInspectVerifiedAt: z.string().nullable(),
    oracleInspectStatus: z.string().min(1),
    hasMacros: z.boolean(),
    externalLinks: z.boolean(),
    staticFormulaCount: z.number().int().nonnegative(),
    staticFunctions: z.array(z.string()),
  })
  .passthrough();

export const ManifestEntrySchema = z.object({
  id: z.string().min(1),
  filename: z.string().min(1),
  domain: z.string().min(1),
  origin: WorkbookOriginSchema,
  source_url: z.string().url(),
  license: z.string().min(1),
  attribution: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256 must be 64 lowercase hex characters"),
  input_refs: z.array(CellRefSchema).min(1),
  output_refs: z.array(CellRefSchema).min(1),
  traps_present: z.array(z.string()),
  is_hero_demo: z.boolean(),
  audit: ManifestAuditSchema.optional(),
  notes: z.string().optional(),
});
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

export const BenchmarkManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.string().min(1),
    workbooksDir: z.string().min(1),
    nexusEndpoint: z.string().url(),
    cohort: z.object({
      external: z.number().int().nonnegative(),
      authored: z.number().int().nonnegative(),
      heroWorkbookId: z.string().min(1),
    }),
    auditNotes: z.array(z.string()),
    entries: z.array(ManifestEntrySchema),
  })
  .superRefine((manifest, ctx) => {
    const ids = new Set<string>();
    const filenames = new Set<string>();
    for (const entry of manifest.entries) {
      if (ids.has(entry.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate workbook id ${entry.id}` });
      }
      ids.add(entry.id);
      if (filenames.has(entry.filename)) {
        ctx.addIssue({ code: "custom", message: `duplicate workbook filename ${entry.filename}` });
      }
      filenames.add(entry.filename);
      if (entry.audit && (entry.audit.hasMacros || entry.audit.externalLinks)) {
        ctx.addIssue({
          code: "custom",
          message: `${entry.id} failed the macro/external-link audit and must not be benchmarked`,
        });
      }
    }
    const external = manifest.entries.filter((entry) => entry.origin === "external_third_party").length;
    const authored = manifest.entries.filter((entry) => entry.origin === "authored_in_buildathon").length;
    if (external !== manifest.cohort.external) {
      ctx.addIssue({
        code: "custom",
        message: `cohort.external is ${manifest.cohort.external} but ${external} external entries exist`,
      });
    }
    if (authored !== manifest.cohort.authored) {
      ctx.addIssue({
        code: "custom",
        message: `cohort.authored is ${manifest.cohort.authored} but ${authored} authored entries exist`,
      });
    }
    const heroes = manifest.entries.filter((entry) => entry.is_hero_demo);
    if (heroes.length !== 1) {
      ctx.addIssue({ code: "custom", message: `exactly one hero workbook is required, found ${heroes.length}` });
    } else if (heroes[0]?.id !== manifest.cohort.heroWorkbookId) {
      ctx.addIssue({
        code: "custom",
        message: `cohort.heroWorkbookId ${manifest.cohort.heroWorkbookId} does not match the is_hero_demo entry ${heroes[0]?.id}`,
      });
    }
  });
export type BenchmarkManifest = z.infer<typeof BenchmarkManifestSchema>;

export function parseManifest(raw: unknown): BenchmarkManifest {
  const parsed = BenchmarkManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid benchmarks/manifest.json:\n${details}`);
  }
  return parsed.data;
}

/** Strip single quotes around sheet names so `'Expenses log'!F2` and `Expenses log!F2` compare equal. */
export function normalizeCellRef(ref: string): string {
  return ref.replace(/^'((?:[^']|'')+)'!/, (_match, sheet: string) => `${sheet.replace(/''/g, "'")}!`);
}
