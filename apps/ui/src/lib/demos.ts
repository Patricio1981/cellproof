export interface DemoWorkbook {
  demoWorkbookId: string;
  label: string;
  origin: "buildathon" | "external";
  /** Whether the engine ships a recorded live run for this demo (`GET /api/replays/:id`). */
  hasReplay: boolean;
}

/** Canonical demo workbook ids served by the engine. Hero demo first (default). */
export const DEMO_WORKBOOKS: readonly DemoWorkbook[] = [
  { demoWorkbookId: "b2b-print-quote-hero", label: "B2B Print Quote (Hero Demo)", origin: "buildathon", hasReplay: true },
  { demoWorkbookId: "tiered-sales-commission", label: "Tiered Sales Commission", origin: "buildathon", hasReplay: false },
  { demoWorkbookId: "freight-zone-weight-tariff", label: "Freight Zone & Weight Tariff", origin: "buildathon", hasReplay: false },
  { demoWorkbookId: "loan-amortization-schedule", label: "Loan Amortization Schedule", origin: "buildathon", hasReplay: false },
  { demoWorkbookId: "ironcalc_invoice", label: "IronCalc Invoice (External)", origin: "external", hasReplay: false },
  { demoWorkbookId: "ironcalc_travel_expenses", label: "IronCalc Travel Expenses (External)", origin: "external", hasReplay: false },
  { demoWorkbookId: "ironcalc_weekly_timesheet", label: "IronCalc Weekly Timesheet (External)", origin: "external", hasReplay: false },
  { demoWorkbookId: "easel_fy27_budget", label: "FY27 Budget (External)", origin: "external", hasReplay: false },
] as const;

export const DEFAULT_DEMO_ID = "b2b-print-quote-hero";

export const NO_REPLAY_TITLE = "Recorded replay is only available for B2B Print Quote (Hero Demo).";

export function demoHasReplay(demoWorkbookId: string | null | undefined): boolean {
  return !!demoWorkbookId && DEMO_WORKBOOKS.some((d) => d.demoWorkbookId === demoWorkbookId && d.hasReplay);
}
