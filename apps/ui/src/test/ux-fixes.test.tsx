import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configFromInspect } from "../lib/studioConfig";
import { Stage1Ingest } from "../stages/Stage1Ingest";
import { Stage3App } from "../stages/Stage3App";
import { buildRun, inspectFixture, liveResponse } from "./fixtures";

const inspectWithRefLabels = {
  ...inspectFixture,
  suggestedInputs: inspectFixture.suggestedInputs.map((input) => ({ ...input, label: input.cellRef })),
  suggestedOutputs: inspectFixture.suggestedOutputs.map((output) => ({ ...output, label: output.cellRef })),
};
const configWithRefLabels = configFromInspect(inspectWithRefLabels);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("UX fixes", () => {
  it("never duplicates the cellRef and resolves a raw-ref output label to its row caption (Stage 3)", async () => {
    const user = userEvent.setup();
    const run = buildRun("verified");
    const artifact = run.completed?.status === "verified" ? run.completed.artifact : null;
    if (run.completed && artifact) {
      run.completed = {
        ...run.completed,
        artifact: {
          ...artifact,
          uiConfig: {
            ...artifact.uiConfig,
            outputCards: artifact.uiConfig.outputCards.map((card) => ({ ...card, label: card.cellRef })),
          },
        },
      };
    }
    render(
      <Stage3App
        inspect={inspectWithRefLabels}
        config={configWithRefLabels}
        run={run}
        exportHref="/api/runs/run-1/export"
        verifyLive={vi.fn().mockResolvedValue(liveResponse)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));

    const verifiedApp = screen.getByRole("region", { name: "Verified app" });
    expect(within(verifiedApp).getAllByText("Quote!B2")).toHaveLength(1);
    expect(within(verifiedApp).getAllByText("Quote!B18")).toHaveLength(1);

    // The raw `Quote!B18` label resolves to the row caption in Quote!A18 ("Total");
    // the cell address is kept once, as the subtle monospace tag.
    const outputCard = screen.getByTestId("output-card-total");
    expect(within(outputCard).getByText("Total")).toBeInTheDocument();
    expect(within(outputCard).getAllByText("Quote!B18")).toHaveLength(1);
    expect(outputCard.querySelectorAll(".font-mono.text-\\[10px\\]")).toHaveLength(1);

    const label = document.querySelector('label[for="input-qty"]');
    expect(label?.textContent).toBe("Quote!B2");

    await user.click(outputCard);
    expect(screen.getByRole("region", { name: "Why this value?" })).toBeInTheDocument();
  });

  it("scrolls the lineage panel into view when an output is selected", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    const user = userEvent.setup();
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFromInspect(inspectFixture)}
        run={buildRun("verified")}
        exportHref="/api/runs/run-1/export"
        verifyLive={vi.fn().mockResolvedValue(liveResponse)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    scrollIntoView.mockClear();
    await user.click(screen.getByTestId("output-card-total"));
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" }),
    );
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("renders primary actions above the lists and hides duplicate cellRef labels (Stage 1)", () => {
    render(
      <Stage1Ingest
        inspect={inspectWithRefLabels}
        loadedDemoId={null}
        inspecting={false}
        inspectError={null}
        config={configWithRefLabels}
        onConfigChange={vi.fn()}
        onLoadDemo={vi.fn()}
        onUpload={vi.fn()}
        onRun={vi.fn()}
        onReplay={vi.fn()}
        runBusy={false}
        runError={null}
        quotaExhausted={false}
        hasApiKey={false}
      />,
    );
    const aside = screen.getByLabelText("Run configuration");
    expect(within(aside).getAllByText("Quote!B2")).toHaveLength(1);
    expect(within(aside).getAllByText("Quote!B18")).toHaveLength(1);

    const runButton = within(aside).getByRole("button", { name: "Run Speculative Tournament" });
    const inputsHeading = within(aside).getByText(/^Inputs/);
    expect(
      runButton.compareDocumentPosition(inputsHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const lists = aside.querySelectorAll("ul");
    expect(lists[0]?.className).toContain("max-h-48");
    expect(lists[0]?.className).toContain("overflow-y-auto");
    expect(lists[1]?.className).toContain("max-h-48");
    expect(lists[1]?.className).toContain("overflow-y-auto");
  });
});
