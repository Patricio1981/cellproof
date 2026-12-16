/**
 * Regression tests for specs/14_AUDIT_P0_FIXES.md (Stage 1 / Stage 3 guardrails and light-lock).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InputFieldSpec, InspectResponse, VerificationCertificate } from "@cellproof/contracts";
import { DEMO_WORKBOOKS, NO_REPLAY_TITLE, demoHasReplay } from "../lib/demos";
import { parseNumericInput, testedNumberRange, workbookErrorHint } from "../lib/cells";
import { configFromInspect, dedupeFieldIds } from "../lib/studioConfig";
import { Stage1Ingest, type Stage1Props } from "../stages/Stage1Ingest";
import { Stage3App } from "../stages/Stage3App";
import type { RunState } from "../lib/runState";
import { CANDIDATE_CODE_TS, buildRun, inspectFixture, liveResponse, verifiedCertificate } from "./fixtures";

// ---------------------------------------------------------------------------
// Fixtures: the hero-like quote plus a free-text string input and a workbook note.

const customerInput: InputFieldSpec = {
  id: "customer",
  cellRef: "Quote!B5",
  label: "Customer",
  valueType: "string",
  defaultValue: { kind: "string", value: "Acme" },
  allowEmpty: true,
  allowInvalid: false,
};

const inspect: InspectResponse = {
  ...inspectFixture,
  sheets: inspectFixture.sheets.map((s) =>
    s.name !== "Quote"
      ? s
      : {
          ...s,
          cells: [
            ...s.cells,
            {
              ref: "Quote!C18" as const,
              row: 18,
              col: 3,
              cachedValue: { kind: "string" as const, value: "Orders below 100 hit the #N/A tier trap" },
              formattedValue: "Orders below 100 hit the #N/A tier trap",
            },
          ],
        },
  ),
  suggestedInputs: [...inspectFixture.suggestedInputs, customerInput],
};
const config = configFromInspect(inspect);

/** Same as the fixture candidate, but quantities below 100 hit a #N/A tier (like the hero demo). */
const NA_CODE_TS = CANDIDATE_CODE_TS.replace(
  "const value: CellValue = { kind: \"number\", value: total };",
  "const value: CellValue = qty < 100 ? { kind: \"error\", code: \"#N/A\" } : { kind: \"number\", value: total };",
);

function runWith(opts: { codeTs?: string; certificate?: VerificationCertificate } = {}): RunState {
  const run = buildRun("verified");
  const completed = run.completed!;
  const artifact = completed.artifact!;
  return {
    ...run,
    completed: {
      ...completed,
      certificate: opts.certificate ?? completed.certificate,
      artifact: {
        ...artifact,
        codeTs: opts.codeTs ?? artifact.codeTs,
        uiConfig: { ...artifact.uiConfig, inputGroups: [{ groupName: "Order", fieldIds: ["qty", "customer"] }] },
      },
    },
  };
}

function renderStage3(run: RunState) {
  return render(
    <Stage3App inspect={inspect} config={config} run={run} exportHref={null} verifyLive={vi.fn().mockResolvedValue(liveResponse)} />,
  );
}

// ---------------------------------------------------------------------------
// Stage 3

describe("Stage 3 — free-text inputs never show the (empty) placeholder", () => {
  it("clearing a string input leaves an empty field, not \"(empty)\"", async () => {
    const user = userEvent.setup();
    renderStage3(runWith());
    const field = (await screen.findByLabelText(/^Customer/)) as HTMLInputElement;
    expect(field.value).toBe("Acme");
    await user.clear(field);
    expect(field.value).toBe("");
    await user.type(field, "B");
    await user.clear(field);
    expect(field.value).toBe("");
    expect(field.value).not.toContain("(empty)");
  });

  it("an empty default renders as \"\" and accidental edge spaces are trimmed on blur", async () => {
    const user = userEvent.setup();
    const emptyDefault = configFromInspect({
      ...inspect,
      suggestedInputs: [inspectFixture.suggestedInputs[0]!, { ...customerInput, defaultValue: { kind: "empty" } }],
    });
    render(<Stage3App inspect={inspect} config={emptyDefault} run={runWith()} exportHref={null} verifyLive={vi.fn()} />);
    const field = (await screen.findByLabelText(/^Customer/)) as HTMLInputElement;
    expect(field.value).toBe("");
    await user.type(field, "  Acme Corp  ");
    expect(field.value).toBe("  Acme Corp  ");
    await user.tab();
    expect(field.value).toBe("Acme Corp");
  });
});

describe("Stage 3 — numeric guardrails", () => {
  it("parses 1,000 as 1000 while keeping the typed text", async () => {
    const user = userEvent.setup();
    renderStage3(runWith());
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    const qty = screen.getByLabelText(/^Quantity/) as HTMLInputElement;
    await user.clear(qty);
    await user.type(qty, "1,000");
    expect(qty.value).toBe("1,000");
    // qty ≥ 100 → rate 0.5: 1000 × 0.5 = 500 (a string "1,000" would have produced 0).
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$500.00"));
    expect(screen.queryByTestId("invalid-number-qty")).not.toBeInTheDocument();
  });

  it("shows an inline warning for non-numeric text", async () => {
    const user = userEvent.setup();
    renderStage3(runWith());
    const qty = (await screen.findByLabelText(/^Quantity/)) as HTMLInputElement;
    await user.clear(qty);
    await user.type(qty, "ten");
    expect(screen.getByTestId("invalid-number-qty")).toHaveTextContent("is not a number");
    expect(qty).toHaveAttribute("aria-invalid", "true");
    await user.clear(qty);
    await user.type(qty, "10");
    expect(screen.queryByTestId("invalid-number-qty")).not.toBeInTheDocument();
  });

  it("badges values outside the certificate's tested domain", async () => {
    const user = userEvent.setup();
    const certificate: VerificationCertificate = {
      ...verifiedCertificate,
      testedDomainSummary: [
        { inputId: "qty", cellRef: "Quote!B2", valueType: "number", testedRangeOrValues: "numbers in [1, 500] (12 distinct)" },
      ],
    };
    renderStage3(runWith({ certificate }));
    const qty = (await screen.findByLabelText(/^Quantity/)) as HTMLInputElement;
    expect(screen.queryByTestId("outside-domain-qty")).not.toBeInTheDocument();
    await user.clear(qty);
    await user.type(qty, "1,000");
    expect(screen.getByTestId("outside-domain-qty")).toHaveTextContent("Outside tested domain");
    await user.clear(qty);
    await user.type(qty, "500");
    expect(screen.queryByTestId("outside-domain-qty")).not.toBeInTheDocument();
  });
});

describe("Stage 3 — Excel errors are explained, never hidden", () => {
  it("#N/A keeps the exact code and adds a business explanation plus the workbook's same-row note", async () => {
    const user = userEvent.setup();
    renderStage3(runWith({ codeTs: NA_CODE_TS }));
    // Default qty 10 < 100 → #N/A.
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("#N/A"));
    expect(screen.getByTestId("error-explanation-total")).toHaveTextContent("No match found: a lookup value is not in its table.");
    expect(screen.getByTestId("error-hint-total")).toHaveTextContent("Workbook note: Orders below 100 hit the #N/A tier trap");

    const qty = screen.getByLabelText(/^Quantity/) as HTMLInputElement;
    await user.clear(qty);
    await user.type(qty, "200");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    expect(screen.queryByTestId("error-explanation-total")).not.toBeInTheDocument();
    expect(screen.queryByTestId("error-hint-total")).not.toBeInTheDocument();
  });
});

describe("input / error helpers", () => {
  it("parseNumericInput accepts thousands separators and rejects text", () => {
    expect(parseNumericInput("1,000")).toEqual({ kind: "number", value: 1000 });
    expect(parseNumericInput(" 12,345.67 ")).toEqual({ kind: "number", value: 12345.67 });
    expect(parseNumericInput("-1,234")).toEqual({ kind: "number", value: -1234 });
    expect(parseNumericInput("2.5e3")).toEqual({ kind: "number", value: 2500 });
    expect(parseNumericInput("  ")).toEqual({ kind: "empty" });
    expect(parseNumericInput("1,00")).toEqual({ kind: "invalid", text: "1,00" });
    expect(parseNumericInput("abc")).toEqual({ kind: "invalid", text: "abc" });
  });

  it("testedNumberRange reads the certificate summary format", () => {
    expect(testedNumberRange("numbers in [-1, 10001] (40 distinct); empty")).toEqual({ min: -1, max: 10001 });
    expect(testedNumberRange("-1 … 10001")).toBeNull();
  });

  it("workbookErrorHint attributes a code-mentioning note only to the error row or a probable-cause input row", () => {
    const sheets = [
      { name: "Quote", cells: [{ row: 32, col: 1, cachedValue: { kind: "string" as const, value: "Order Total" } }] },
      { name: "Rates", cells: [{ row: 10, col: 1, cachedValue: { kind: "string" as const, value: "Quantities below 100 return #N/A by design." } }] },
    ];
    // No probable-cause input: a note from an unrelated row is never borrowed.
    expect(workbookErrorHint(sheets, "Quote!D32", "#N/A", "Order Total")).toBeNull();
    // An empty input on the note's row: that input's note is shown.
    expect(
      workbookErrorHint(sheets, "Quote!D32", "#N/A", "Order Total", [
        { cellRef: "Rates!B10", value: { kind: "empty" } },
      ]),
    ).toBe("Quantities below 100 return #N/A by design.");
    // A numeric input is not a probable cause, even on the note's row.
    expect(
      workbookErrorHint(sheets, "Quote!D32", "#N/A", "Order Total", [
        { cellRef: "Rates!B10", value: { kind: "number", value: 250 } },
      ]),
    ).toBeNull();
    expect(workbookErrorHint(sheets, "Quote!D32", "#DIV/0!", "Order Total")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ID de-duplication (defensive, mirrors the engine)

describe("configFromInspect de-duplicates ids across inputs and outputs", () => {
  it("renames a colliding output so StartRunRequest ids are unique (loan-amortization-schedule)", () => {
    const loanLike: InspectResponse = {
      ...inspectFixture,
      suggestedInputs: [{ ...inspectFixture.suggestedInputs[0]!, id: "principal", cellRef: "Loan!B4" }],
      suggestedOutputs: [
        { ...inspectFixture.suggestedOutputs[0]!, id: "principal", cellRef: "Schedule!D4" },
        { ...inspectFixture.suggestedOutputs[0]!, id: "principal", cellRef: "Schedule!D4" },
      ],
    };
    const cfg = configFromInspect(loanLike);
    const ids = [...cfg.inputs, ...cfg.outputs].map((f) => f.id);
    expect(ids).toEqual(["principal", "principal_schedule_d4", "principal_schedule_d4_2"]);
    expect(dedupeFieldIds([{ id: "a", cellRef: "S!A1" }], [{ id: "b", cellRef: "S!B1" }]).outputs[0]!.id).toBe("b");
  });
});

// ---------------------------------------------------------------------------
// Stage 1 — Replay button only where a recording exists

function stage1(loadedDemoId: string | null, extra: Partial<Stage1Props> = {}) {
  return render(
    <Stage1Ingest
      inspect={inspectFixture}
      loadedDemoId={loadedDemoId}
      inspecting={false}
      inspectError={null}
      config={configFromInspect(inspectFixture)}
      onConfigChange={vi.fn()}
      onLoadDemo={vi.fn()}
      onUpload={vi.fn()}
      onRun={vi.fn()}
      onReplay={vi.fn()}
      runBusy={false}
      runError={null}
      quotaExhausted={false}
      hasApiKey={false}
      {...extra}
    />,
  );
}

describe("Stage 1 — Replay Recorded Live Run", () => {
  it("DEMO_WORKBOOKS flags only the hero demo as having a replay", () => {
    expect(DEMO_WORKBOOKS.filter((d) => d.hasReplay).map((d) => d.demoWorkbookId)).toEqual(["b2b-print-quote-hero"]);
    expect(demoHasReplay("b2b-print-quote-hero")).toBe(true);
    expect(demoHasReplay("loan-amortization-schedule")).toBe(false);
    expect(demoHasReplay(null)).toBe(false);
  });

  it("is disabled with a clear title for demos without a recorded replay (no HTTP 404)", async () => {
    const user = userEvent.setup();
    const onReplay = vi.fn();
    stage1("loan-amortization-schedule", { onReplay, quotaExhausted: true });
    const replay = screen.getByRole("button", { name: "Replay Recorded Live Run" });
    expect(replay).toBeDisabled();
    expect(replay).toHaveAttribute("title", NO_REPLAY_TITLE);
    expect(NO_REPLAY_TITLE).toBe("Recorded replay is only available for B2B Print Quote (Hero Demo).");
    expect(replay.className).not.toContain("ring-amber-400/60");
    await user.click(replay);
    expect(onReplay).not.toHaveBeenCalled();
  });

  it("is disabled for uploaded workbooks and enabled for the hero demo", async () => {
    const user = userEvent.setup();
    const { unmount } = stage1(null);
    expect(screen.getByRole("button", { name: "Replay Recorded Live Run" })).toBeDisabled();
    unmount();
    const onReplay = vi.fn();
    stage1("b2b-print-quote-hero", { onReplay });
    const replay = screen.getByRole("button", { name: "Replay Recorded Live Run" });
    expect(replay).toBeEnabled();
    await user.click(replay);
    expect(onReplay).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Light-lock

describe("Chrome forced-dark-mode lock", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

  it("index.html declares color-scheme only light and darkreader-lock", () => {
    const html = read("../../index.html");
    expect(html).toMatch(/<meta name="color-scheme" content="only light"\s*\/>/);
    expect(html).toMatch(/<meta name="darkreader-lock"\s*\/>/);
  });

  it("index.css uses `color-scheme: only light` everywhere", () => {
    const css = read("../index.css");
    const decls = css.match(/color-scheme:[^;]+;/g) ?? [];
    expect(decls.length).toBeGreaterThan(0);
    for (const d of decls) expect(d).toBe("color-scheme: only light;");
  });
});
