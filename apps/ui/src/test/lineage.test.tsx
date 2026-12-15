import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { computeLineage, buildBreadcrumb } from "../lib/lineage";
import { cellKey, expandRef } from "../lib/cells";
import { Stage3App } from "../stages/Stage3App";
import { buildRun, configFixture, inspectFixture, liveResponse, num } from "./fixtures";

describe("deterministic dependencyGraph lineage", () => {
  it("expands range refs like 'Tiered Rates'!A2:C4 for highlighting only", () => {
    const expanded = expandRef("'Tiered Rates'!A2:C4");
    expect(expanded?.keys).toHaveLength(9);
    expect(expanded?.refs[0]).toBe("'Tiered Rates'!A2");
    expect(expanded?.refs[8]).toBe("'Tiered Rates'!C4");

    const lineage = computeLineage(inspectFixture.dependencyGraph, "Quote!B18");
    expect(lineage.highlightKeys.has(cellKey("Quote", 18, 2))).toBe(true);
    expect(lineage.highlightKeys.has(cellKey("Quote", 3, 2))).toBe(true);
    expect(lineage.highlightKeys.has(cellKey("Quote", 2, 2))).toBe(true);
    for (let r = 2; r <= 4; r++) {
      for (let c = 1; c <= 3; c++) expect(lineage.highlightKeys.has(cellKey("Tiered Rates", r, c))).toBe(true);
    }
    expect(lineage.highlightKeys.has(cellKey("Tiered Rates", 5, 1))).toBe(false);
    expect(lineage.countsBySheet.get("Tiered Rates")).toBe(9);
    // The range stays a single breadcrumb step (not 9 fabricated steps).
    expect(lineage.steps.filter((s) => s.isRange).map((s) => s.ref)).toEqual(["'Tiered Rates'!A2:C4"]);
  });

  it("reads values from baselineIntermediates, then from oracleIntermediates", () => {
    const lineage = computeLineage(inspectFixture.dependencyGraph, "Quote!B18");
    const baseline = buildBreadcrumb(lineage, inspectFixture.sheets, { "Quote!B18": num(12.5), "Quote!B3": num(1.25) }, "baseline");
    const b18 = baseline.find((i) => i.step.ref === "Quote!B18");
    expect(b18?.formula).toBe("=ROUND(B2*B3,2)");
    expect(b18?.value).toEqual(num(12.5));
    expect(b18?.source).toBe("libreoffice_baseline");

    const live = buildBreadcrumb(lineage, inspectFixture.sheets, liveResponse.oracleIntermediates, "live");
    expect(live.find((i) => i.step.ref === "Quote!B3")?.value).toEqual(num(0.5));
    expect(live.find((i) => i.step.ref === "Quote!B3")?.source).toBe("libreoffice_live");
  });

  it("highlights upstream cells in the grid on output click and keeps candidate trace separate", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue(liveResponse);
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={buildRun("verified")}
        exportHref="/api/runs/run-1/export"
        verifyLive={verifyLive}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    await user.click(screen.getByTestId("output-card-total"));

    const crumb = screen.getByTestId("lineage-breadcrumb");
    expect(within(crumb).getByText("=ROUND(B2*B3,2)")).toBeInTheDocument();
    expect(within(crumb).getByText("= 12.5")).toBeInTheDocument();
    expect(within(crumb).getByText("= 1.25")).toBeInTheDocument();
    expect(within(crumb).getByText("'Tiered Rates'!A2:C4")).toBeInTheDocument();
    // The LLM's self-reported trace never appears in the lineage breadcrumb…
    expect(within(crumb).queryByText(/LLM self-reported/)).not.toBeInTheDocument();
    // …only in the collapsible "Candidate Debug Trace" panel.
    const debug = screen.getByTestId("candidate-debug-trace");
    expect(within(debug).getByText("Candidate Debug Trace")).toBeInTheDocument();
    expect(within(debug).getByText(/LLM self-reported total step/)).toBeInTheDocument();

    // Grid: output sheet cells are highlighted…
    const grid = screen.getByLabelText("Original workbook");
    expect(grid.querySelector('[data-ref="Quote!B18"]')).toHaveAttribute("data-lineage", "true");
    expect(grid.querySelector('[data-ref="Quote!B2"]')).toHaveAttribute("data-lineage", "true");
    expect(grid.querySelector('[data-ref="Quote!C2"]')).not.toHaveAttribute("data-lineage");
    // …and the expanded range on the 'Tiered Rates' sheet too.
    await user.click(within(grid).getByRole("tab", { name: /Tiered Rates/ }));
    for (const ref of ["A2", "B2", "C2", "A3", "B3", "C3", "A4", "B4", "C4"]) {
      expect(grid.querySelector(`[data-ref="'Tiered Rates'!${ref}"]`)).toHaveAttribute("data-lineage", "true");
    }
    expect(grid.querySelector(`[data-ref="'Tiered Rates'!A5"]`)).not.toHaveAttribute("data-lineage");
    expect(grid.querySelector(`[data-ref="'Tiered Rates'!D2"]`)).not.toHaveAttribute("data-lineage");

    // Compare Live swaps lineage values to VerifyLiveResponse.oracleIntermediates.
    const qty = screen.getByLabelText(/Quantity/);
    await user.clear(qty);
    await user.type(qty, "200");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    expect(verifyLive).toHaveBeenCalledWith("run-1", { qty: num(200) });
    await waitFor(() => expect(screen.getByTestId("compare-status")).toHaveTextContent("Match (0 diff)"));
    expect(screen.getAllByText("LibreOffice Calc 24.2.7.2").length).toBeGreaterThan(0);
    const crumbAfter = screen.getByTestId("lineage-breadcrumb");
    expect(within(crumbAfter).getByText("= 100")).toBeInTheDocument();
    expect(within(crumbAfter).getByText("= 0.5")).toBeInTheDocument();
    expect(within(crumbAfter).getByText("= 200")).toBeInTheDocument();
  });
});
