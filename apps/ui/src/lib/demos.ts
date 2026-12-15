export interface DemoWorkbook {
  demoWorkbookId: string;
  label: string;
  origin: "buildathon" | "external";
}

/** Canonical demo workbook ids served by the engine. Hero demo first (default). */
export const DEMO_WORKBOOKS: readonly DemoWorkbook[] = [
  { demoWorkbookId: "b2b-print-quote-hero", label: "B2B Print Quote (Hero Demo)", origin: "buildathon" },
  { demoWorkbookId: "tiered-sales-commission", label: "Tiered Sales Commission", origin: "buildathon" },
  { demoWorkbookId: "freight-zone-weight-tariff", label: "Freight Zone & Weight Tariff", origin: "buildathon" },
  { demoWorkbookId: "loan-amortization-schedule", label: "Loan Amortization Schedule", origin: "buildathon" },
  { demoWorkbookId: "ironcalc_invoice", label: "IronCalc Invoice (External)", origin: "external" },
  { demoWorkbookId: "ironcalc_travel_expenses", label: "IronCalc Travel Expenses (External)", origin: "external" },
  { demoWorkbookId: "ironcalc_weekly_timesheet", label: "IronCalc Weekly Timesheet (External)", origin: "external" },
  { demoWorkbookId: "easel_fy27_budget", label: "FY27 Budget (External)", origin: "external" },
] as const;

export const DEFAULT_DEMO_ID = "b2b-print-quote-hero";
