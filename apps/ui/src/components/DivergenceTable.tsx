import type { DivergenceExample } from "@cellproof/contracts";
import { formatCellValue } from "../lib/cells";

export function DivergenceTable({
  divergences,
  oracleName,
  caption,
}: {
  divergences: DivergenceExample[];
  oracleName: string;
  caption?: string;
}) {
  if (divergences.length === 0) {
    return <p className="text-xs text-stone-500">No sample divergences were reported for this candidate.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs" aria-label={caption ?? "Train divergences"}>
        {caption && <caption className="mb-1 text-left text-[11px] text-stone-500">{caption}</caption>}
        <thead className="text-stone-600">
          <tr>
            <th className="border-b border-stone-200 px-1.5 py-1 font-medium">Case</th>
            <th className="border-b border-stone-200 px-1.5 py-1 font-medium">Inputs</th>
            <th className="border-b border-stone-200 px-1.5 py-1 font-medium">Output</th>
            <th className="border-b border-stone-200 px-1.5 py-1 font-medium">{oracleName}</th>
            <th className="border-b border-stone-200 px-1.5 py-1 font-medium">Candidate</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {divergences.map((d, i) => (
            <tr key={`${d.caseId}-${d.outputId}-${i}`} className="align-top">
              <td className="border-b border-stone-100 px-1.5 py-1 text-stone-700">
                {d.caseId}
                <span className="ml-1 rounded bg-stone-100 px-1 text-[10px] text-stone-600">{d.category}</span>
              </td>
              <td className="max-w-64 border-b border-stone-100 px-1.5 py-1 text-stone-500">
                {Object.entries(d.inputs)
                  .map(([k, v]) => `${k}=${formatCellValue(v)}`)
                  .join(", ")}
              </td>
              <td className="border-b border-stone-100 px-1.5 py-1 text-stone-700">{d.outputId}</td>
              <td className="border-b border-stone-100 px-1.5 py-1 text-emerald-700">{formatCellValue(d.expectedExcel)}</td>
              <td className="border-b border-stone-100 px-1.5 py-1 text-rose-700">
                {d.runtimeError ? `Runtime error: ${d.runtimeError}` : formatCellValue(d.actualCandidate)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
