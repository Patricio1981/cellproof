import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { compileCalculate, transpileCandidate } from "../lib/calculator";
import { Stage3App } from "../stages/Stage3App";
import { BenchmarkTable, Stage4Benchmark } from "../stages/Stage4Benchmark";
import { benchmarkReport, buildRun, CANDIDATE_CODE_TS, configFixture, inspectFixture, liveResponse, num } from "./fixtures";

describe("Stage 3 — live calculate() from codeTs via sucrase", () => {
  it("transpiles TypeScript and executes calculate()", () => {
    const js = transpileCandidate(CANDIDATE_CODE_TS);
    expect(js).not.toMatch(/:\s*number/);
    const calculate = compileCalculate(CANDIDATE_CODE_TS);
    expect(calculate({ qty: num(10) }).outputs.total).toEqual(num(12.5));
    expect(calculate({ qty: num(200) }).outputs.total).toEqual(num(100));
  });

  it("refuses generated code that imports modules", () => {
    expect(() => compileCalculate('import fs from "fs"; export function calculate() { return fs; }')).toThrow(
      /must not import/,
    );
  });

  it("re-runs calculate() on every input change and shows the certificate", async () => {
    const user = userEvent.setup();
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={buildRun("verified")}
        exportHref="/api/runs/run-1/export"
        verifyLive={vi.fn().mockResolvedValue(liveResponse)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    const qty = screen.getByLabelText(/Quantity/);
    await user.clear(qty);
    await user.type(qty, "150");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$75.00"));

    expect(screen.getByTestId("certificate-headline")).toHaveTextContent(
      "Matches LibreOffice Calc 24.2.7.2 — Verified on 28 unseen held-out cases (seed 20261214)",
    );
    expect(screen.getByText("Dates before 1900 are not tested.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Export Code & Tests (.zip)" })).toHaveAttribute(
      "href",
      "/api/runs/run-1/export",
    );
  });

  it("does not render an app from an unverified run", () => {
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("unverified")} exportHref={null} verifyLive={vi.fn()} />,
    );
    expect(screen.getAllByText("No verified implementation found").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /Export Code/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Matches LibreOffice/)).not.toBeInTheDocument();
  });
});

describe("Stage 4 — Benchmark", () => {
  it("shows a clean empty state when results are empty", () => {
    render(<BenchmarkTable report={{ ...benchmarkReport, results: [] }} />);
    expect(screen.getByTestId("benchmark-empty")).toHaveTextContent("No benchmark results have been recorded yet.");
  });

  it("renders the paired-metrics table honestly", async () => {
    const fetchReport = vi.fn().mockResolvedValue(benchmarkReport);
    render(<Stage4Benchmark fetchReport={fetchReport} />);
    const rows = await screen.findAllByTestId("benchmark-row");
    expect(rows).toHaveLength(2);

    const [ext, own] = rows as [HTMLElement, HTMLElement];
    expect(within(ext).getByText("External Third-Party")).toBeInTheDocument();
    expect(within(ext).getByText("Fail")).toBeInTheDocument();
    expect(within(ext).getByText("Pass")).toBeInTheDocument();
    expect(within(ext).getByText("41.0 s")).toBeInTheDocument();
    expect(within(ext).getByText("N/A / 9")).toBeInTheDocument(); // null tokens → N/A
    expect(within(ext).getByText("Single-shot mis-rounded half-cent tax lines.")).toBeInTheDocument();

    expect(within(own).getByText("Buildathon MIT")).toBeInTheDocument();
    expect(within(own).getAllByText("Fail")).toHaveLength(2);
    expect(within(own).getByText("Not verified")).toBeInTheDocument();
    expect(within(own).getByTestId("partial-convergence")).toHaveTextContent("70/72 passed (2 residual divergences)");
    expect(screen.getByRole("columnheader", { name: "Limits / Failure Notes" })).toBeInTheDocument();
  });
});
