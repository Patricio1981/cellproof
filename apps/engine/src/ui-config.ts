/**
 * Deterministic `GeneratedUiConfig` derived from the confirmed input/output specs
 * (no LLM involvement, so the declarative UI never depends on model output).
 */
import type { GeneratedUiConfig, InputFieldSpec, OutputFieldSpec } from "@cellproof/contracts";

type Formatting = GeneratedUiConfig["formatting"][string];

/**
 * Explicit currency symbol of a number format, or `null`. Only an actual symbol counts:
 * `[$€-407]` / `[$USD-409]` → the bracketed symbol; `$`, `\$`, `"€"`, `£`, `¥` in the body.
 * A bare locale tag such as `[$-409]`, a color like `[Red]`, or unit text (`0.0 "kg"`) is not money.
 */
export function currencySymbolOf(fmt: string): string | null {
  for (const m of fmt.matchAll(/\[\$([^\]-]*)(?:-[0-9A-Fa-f]+)?\]/g)) {
    const sym = m[1]?.trim();
    if (sym) return sym;
  }
  const body = fmt.replace(/\[[^\]]*\]/g, "");
  return /[$€£¥]/.exec(body)?.[0] ?? null;
}

export function formattingFor(o: OutputFieldSpec): Formatting {
  const fmt = o.numberFormat ?? "";
  if (o.valueType === "boolean") return { displayStyle: "boolean" };
  if (o.valueType === "string") return { displayStyle: "text" };
  if (fmt.includes("%")) {
    // Not anchored to `%`: LibreOffice writes e.g. `0.00\ %` (escaped space before the sign).
    const decimals = /\.(0+)/.exec(fmt)?.[1]?.length ?? 0;
    return { displayStyle: "percent", decimals };
  }
  const currency = currencySymbolOf(fmt);
  if (currency) {
    const decimals = /\.(0+)/.exec(fmt)?.[1]?.length ?? 2;
    return { displayStyle: "currency", currencySymbol: currency, decimals };
  }
  if (/^#,##0$|^0$/.test(fmt)) return { displayStyle: "integer", decimals: 0 };
  const decimals = /\.(0+)/.exec(fmt)?.[1]?.length;
  return decimals !== undefined ? { displayStyle: "decimal", decimals } : { displayStyle: "decimal" };
}

/** One title word: acronyms and alphanumeric codes (`b2b`, `fy27`, `VAT`) are upper-cased, others Title Cased. */
function titleWord(word: string): string {
  if (/\d/.test(word) && /[a-z]/i.test(word)) return word.toUpperCase();
  if (word.length > 1 && word === word.toUpperCase() && /[A-Z]/.test(word)) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Human app title from a workbook filename: `b2b-print-quote-hero.xlsx` → `B2B Print Quote`,
 * `easel_fy27_budget.xlsx` → `Easel FY27 Budget`. Drops the extension and trailing `-hero` /
 * `-demo` slug suffixes; falls back to `Calculator` when nothing is left.
 */
export function humanizeWorkbookTitle(workbookName: string): string {
  const base = workbookName
    .replace(/^.*[\\/]/, "")
    .replace(/\.(xlsx|xlsm|xls)$/i, "")
    .trim();
  const words = base.split(/[-_\s]+/).filter((w) => w !== "");
  while (words.length > 1 && /^(hero|demo)$/i.test(words[words.length - 1]!)) words.pop();
  const title = words.map(titleWord).join(" ").trim();
  return title || "Calculator";
}

export function buildUiConfig(
  workbookName: string,
  inputs: InputFieldSpec[],
  outputs: OutputFieldSpec[],
): GeneratedUiConfig {
  const groups = new Map<string, string[]>();
  for (const i of inputs) {
    const sheet = i.cellRef.slice(0, i.cellRef.lastIndexOf("!")).replace(/^'|'$/g, "");
    const list = groups.get(sheet) ?? [];
    list.push(i.id);
    groups.set(sheet, list);
  }
  const title = humanizeWorkbookTitle(workbookName);
  const formatting: GeneratedUiConfig["formatting"] = {};
  for (const o of outputs) formatting[o.id] = formattingFor(o);
  return {
    title,
    description: `Web calculator generated from ${workbookName}, verified case-by-case against LibreOffice Calc.`,
    inputGroups: [...groups.entries()].map(([groupName, fieldIds]) => ({ groupName, fieldIds })),
    outputCards: outputs.map((o, idx) => ({
      outputId: o.id,
      cellRef: o.cellRef,
      label: o.label || o.id,
      ...(idx === outputs.length - 1 ? { highlightPrimary: true } : {}),
    })),
    formatting,
  };
}
