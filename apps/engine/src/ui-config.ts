/**
 * Deterministic `GeneratedUiConfig` derived from the confirmed input/output specs
 * (no LLM involvement, so the declarative UI never depends on model output).
 */
import type { GeneratedUiConfig, InputFieldSpec, OutputFieldSpec } from "@cellproof/contracts";

type Formatting = GeneratedUiConfig["formatting"][string];

export function formattingFor(o: OutputFieldSpec): Formatting {
  const fmt = o.numberFormat ?? "";
  if (o.valueType === "boolean") return { displayStyle: "boolean" };
  if (o.valueType === "string") return { displayStyle: "text" };
  if (fmt.includes("%")) {
    const decimals = /\.(0+)%/.exec(fmt)?.[1]?.length ?? 0;
    return { displayStyle: "percent", decimals };
  }
  const currency = /[$€£¥]/.exec(fmt)?.[0];
  if (currency || /currency|\[\$/i.test(fmt)) {
    const decimals = /\.(0+)/.exec(fmt)?.[1]?.length ?? 2;
    return { displayStyle: "currency", currencySymbol: currency ?? "$", decimals };
  }
  if (/^#,##0$|^0$/.test(fmt)) return { displayStyle: "integer", decimals: 0 };
  const decimals = /\.(0+)/.exec(fmt)?.[1]?.length;
  return decimals !== undefined ? { displayStyle: "decimal", decimals } : { displayStyle: "decimal" };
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
  const title = workbookName.replace(/\.(xlsx|xlsm|xls)$/i, "").replace(/[-_]+/g, " ").trim() || "Calculator";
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
