import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { Hud } from "../components/Hud";
import { call, summary } from "./fixtures";

const noop = vi.fn();

describe("Nexus Auto Telemetry HUD — null safety", () => {
  it('renders "N/A" for TTFT and Decode tok/s when Nexus did not report them', () => {
    render(
      <Hud
        status="Running"
        isRecordedReplay={false}
        calls={[call({ ttftMs: null, decodeTokPerSec: null })]}
        cumulative={null}
        apiKey={null}
        onApiKeyChange={noop}
        onOpenBenchmark={noop}
      />,
    );
    expect(screen.getByTestId("hud-ttft-ms-")).toHaveTextContent("N/A");
    expect(screen.getByTestId("hud-decode-tok-s")).toHaveTextContent("N/A");
    expect(screen.getByTestId("hud-status")).toHaveTextContent("Running");
    // Cost is not invented when no call reported it.
    expect(screen.queryByText("Cost")).not.toBeInTheDocument();
    // A null served model is shown honestly.
    expect(screen.getByText("auto (model hidden by gateway) ×1")).toBeInTheDocument();
    expect(screen.queryByText("RECORDED REPLAY")).not.toBeInTheDocument();
  });

  it('shows the amber "RECORDED REPLAY" badge, model histogram and real measured values', () => {
    render(
      <Hud
        status="Verified"
        isRecordedReplay
        calls={[
          call({ callId: "a", ttftMs: 300, decodeTokPerSec: 100, streamUsed: true, costUsd: 0.01 }),
          call({ callId: "b", ttftMs: 500, decodeTokPerSec: null, streamUsed: true }),
        ]}
        cumulative={summary}
        apiKey={null}
        onApiKeyChange={noop}
        onOpenBenchmark={noop}
      />,
    );
    expect(screen.getByTestId("hud-recorded-replay")).toHaveTextContent("RECORDED REPLAY");
    expect(screen.getByTestId("hud-status")).toHaveTextContent("Verified");
    expect(screen.getByTestId("hud-ttft-ms-")).toHaveTextContent("400");
    expect(screen.getByTestId("hud-decode-tok-s")).toHaveTextContent("100.0");
    expect(screen.getByTestId("hud-tokens")).toHaveTextContent("13,500");
    expect(screen.getByTestId("hud-cost")).toHaveTextContent("$0.0100");
    const models = screen.getByLabelText("Served models");
    expect(within(models).getByText("glm-5p3-fast ×7")).toBeInTheDocument();
    expect(within(models).getByText("auto (model hidden by gateway) ×2")).toBeInTheDocument();
    expect(screen.getByTestId("hud-nexus-time")).toHaveTextContent("18.0 s");
    expect(screen.getByTestId("hud-oracle-time")).toHaveTextContent("2.4 s");
    expect(screen.getByRole("button", { name: "API Key (BYOK)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Benchmark" })).toBeInTheDocument();
  });
});
