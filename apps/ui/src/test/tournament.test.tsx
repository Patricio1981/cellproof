import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { buildRun } from "./fixtures";

describe("Stage 2 — Speculative Tournament", () => {
  it("renders a dimmed pruned branch with a 1-line headlineCounterexample chip", () => {
    render(<Stage2Tournament run={buildRun("verified")} onOpenApp={() => {}} />);
    expect(screen.getByTestId("root-oracle")).toHaveTextContent("Root Oracle (68 train + 28 held-out cases)");

    const pruned = screen.getByTestId("node-n0-a");
    expect(pruned).toHaveAttribute("data-pruned", "true");
    expect(pruned.className).toContain("opacity-50");
    const chip = within(pruned).getByTestId("counterexample-chip");
    expect(chip).toHaveTextContent("ROUND(-2.5,0) · LibreOffice -3 · candidate -2");
    expect(chip.className).toContain("truncate");
    expect(chip.className).toContain("whitespace-nowrap");

    const winner = screen.getByTestId("node-n0-b");
    expect(winner).toHaveAttribute("data-winner", "true");
    expect(winner.className).toContain("border-emerald-500");
    expect(within(winner).getByText("0 train + 0 held-out divergences")).toBeInTheDocument();
    expect(screen.queryByText("No verified implementation found")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Tournament vs Single-shot")).toBeInTheDocument();
  });

  it("opens the node inspector with train divergences and honest N/A telemetry linkage", async () => {
    const user = userEvent.setup();
    render(<Stage2Tournament run={buildRun("verified")} onOpenApp={() => {}} />);
    await user.click(screen.getByTestId("node-n0-a"));
    const inspector = screen.getByLabelText("Node inspector");
    expect(within(inspector).getByText("boundary-07")).toBeInTheDocument();
    expect(within(inspector).getByText("No telemetry call is linked to this node in the event stream.")).toBeInTheDocument();
  });

  it('shows the honest "No verified implementation found" banner on unverified completion', () => {
    render(<Stage2Tournament run={buildRun("unverified")} onOpenApp={() => {}} />);
    const banner = screen.getByTestId("unverified-banner");
    expect(within(banner).getByText("No verified implementation found")).toBeInTheDocument();
    expect(banner).toHaveTextContent("best candidate had 2 held-out divergences");
    // Best candidate's divergences are shown…
    expect(within(banner).getByText(/Best candidate/)).toHaveTextContent("2 train + 2 held-out divergences");
    expect(within(banner).getByText("boundary-07")).toBeInTheDocument();
    // …without crowning a false winner.
    expect(document.querySelector('[data-winner="true"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Verified App" })).not.toBeInTheDocument();
  });
});
