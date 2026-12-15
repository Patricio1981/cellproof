#!/usr/bin/env node
/**
 * Author Cohort B — the 4 clean-room MIT workbooks created during the buildathon
 * (specs/04_EXCEL_TRAPS_AND_BENCHMARK_PLAN.md §3). Formulas only: the Modal
 * LibreOffice oracle recalculates every case and remains the sole source of
 * expected values. Any cached values written by ExcelJS or a local recalc are
 * previews, never oracle results.
 *
 * Deliberate traps are documented in benchmarks/manifest.json (traps_present)
 * and in the workbook's document properties. No macros, no external links,
 * no PII: every name/amount is synthetic.
 */
import ExcelJS from "exceljs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const workbooksDir = join(here, "..", "workbooks");

const AUTHORED_AT = "2026-12-15";
const LICENSE = "MIT";

const money = '"$"#,##0.00';
const money4 = '"$"#,##0.0000';
const percent = "0.00%";
const integer = "0";
const decimal = "0.00";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function prepareWorkbook({ title, subject, traps }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "CellProof buildathon (clean-room fixture)";
  wb.lastModifiedBy = "CellProof buildathon";
  wb.created = new Date(`${AUTHORED_AT}T12:00:00Z`);
  wb.modified = new Date(`${AUTHORED_AT}T12:00:00Z`);
  wb.title = title;
  wb.subject = subject;
  wb.company = "CellProof";
  wb.description =
    `Clean-room MIT fixture authored during the Fireworks Ultra-fast Buildathon. ` +
    `Synthetic data only. Deliberate Excel traps: ${traps.join("; ")}. ` +
    `LibreOffice (Modal oracle) recalculates all formulas; cached values are previews.`;
  wb.calcProperties.fullCalcOnLoad = true;
  return wb;
}

function titleRow(ws, text, span = 5) {
  ws.mergeCells(1, 1, 1, span);
  const cell = ws.getCell(1, 1);
  cell.value = text;
  cell.font = { bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
  cell.alignment = { vertical: "middle" };
  ws.getRow(1).height = 24;
}

function headerRow(ws, row, values) {
  values.forEach((value, index) => {
    const cell = ws.getCell(row, index + 1);
    cell.value = value;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2E75B6" } };
    cell.alignment = { horizontal: "center", wrapText: true };
  });
}

function inputCell(ws, ref, value, format) {
  const cell = ws.getCell(ref);
  cell.value = value;
  if (format) cell.numFmt = format;
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEBF7" } };
  cell.font = { color: { argb: "FF1F3864" } };
  return cell;
}

function formulaCell(ws, ref, formula, format) {
  const cell = ws.getCell(ref);
  cell.value = { formula };
  if (format) cell.numFmt = format;
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2EFDA" } };
  return cell;
}

function noteCell(ws, ref, text) {
  const cell = ws.getCell(ref);
  cell.value = text;
  cell.font = { italic: true, color: { argb: "FF7F6000" } };
  cell.alignment = { wrapText: true };
}

function setWidths(ws, widths) {
  widths.forEach((width, index) => {
    ws.getColumn(index + 1).width = width;
  });
}

/* ------------------------------------------------------------------------- */
/* 7. Hero — B2B print quote                                                  */
/* ------------------------------------------------------------------------- */
async function buildPrintQuote() {
  const traps = [
    "VLOOKUP(...,TRUE) volume tiers return #N/A below the 100-unit minimum",
    "case-insensitive urgency lookup (VLOOKUP ... FALSE)",
    "optional handling fee: blank vs 0 changes the status output",
    "IFERROR catches #DIV/0! on unit margin when quantity is 0",
    "ROUND half-away-from-zero at .005 and on negative amounts",
  ];
  const wb = prepareWorkbook({
    title: "B2B Print Quote — CellProof hero workbook",
    subject: "Clean-room B2B print quoting with deliberate Excel traps",
    traps,
  });

  // Create the visible Quote sheet first so it is the active landing tab.
  const q = wb.addWorksheet("Quote");

  /* Tiered Rates */
  const tiers = wb.addWorksheet("Tiered Rates");
  titleRow(tiers, "Volume tiers (ascending — VLOOKUP approximate match)", 4);
  headerRow(tiers, 3, ["Min Qty", "Discount Rate", "Effective Multiplier", "Tier Label"]);
  const tierRows = [
    [100, 0.05],
    [500, 0.1],
    [1000, 0.15],
    [5000, 0.22],
  ];
  tierRows.forEach(([minQty, rate], index) => {
    const row = 4 + index;
    inputCell(tiers, `A${row}`, minQty, integer);
    inputCell(tiers, `B${row}`, rate, percent);
    formulaCell(tiers, `C${row}`, `1-B${row}`, "0.0000");
    formulaCell(tiers, `D${row}`, `"Volume "&A${row}&"+"`);
  });
  noteCell(
    tiers,
    "A10",
    "Trap: quantities below 100 are outside the rate table, so VLOOKUP(...,TRUE) returns #N/A by design.",
  );
  setWidths(tiers, [12, 16, 22, 18]);

  /* Tax & Discounts */
  const tax = wb.addWorksheet("Tax & Discounts");
  titleRow(tax, "Urgency surcharges and tax assumptions", 3);
  headerRow(tax, 3, ["Urgency", "Surcharge Rate", "Multiplier"]);
  const urgencyRows = [
    ["Standard", 0],
    ["Rush", 0.15],
    ["Same-Day", 0.3],
  ];
  urgencyRows.forEach(([label, rate], index) => {
    const row = 4 + index;
    inputCell(tax, `A${row}`, label);
    inputCell(tax, `B${row}`, rate, percent);
    formulaCell(tax, `C${row}`, `1+B${row}`, "0.0000");
  });
  inputCell(tax, "A9", "Tax Rate");
  inputCell(tax, "B9", 0.0825, percent);
  inputCell(tax, "A10", "Flat Coupon Discount");
  inputCell(tax, "B10", 25, money);
  inputCell(tax, "A11", "Minimum Order Value");
  inputCell(tax, "B11", 50, money);
  noteCell(
    tax,
    "A13",
    "Trap: VLOOKUP(...,FALSE) is case-insensitive, so RUSH / rush / Rush all resolve to the same rate.",
  );
  setWidths(tax, [28, 18, 16]);

  /* Quote */
  titleRow(q, "B2B Print Quote — hero demo", 5);
  headerRow(q, 3, ["Input", "Value", "Notes"]);
  const inputs = [
    ["Quantity", "B4", 250, integer, "Orders below 100 hit the #N/A tier trap"],
    ["Urgency", "B5", "Rush", undefined, "Standard / Rush / Same-Day (case-insensitive lookup)"],
    ["Optional Handling Fee", "B6", 0, money, "Blank means no fee; 0 is an explicit zero"],
    ["Coupon Discount", "B7", 25, money, "Flat amount, capped at the discounted subtotal"],
    ["Setup Fee", "B8", 120, money, "One-off plate setup"],
    ["Paper Cost / Unit", "B9", 0.85, money4, "Synthetic"],
    ["Ink Cost / Unit", "B10", 0.32, money4, "Synthetic"],
    ["Finishing Cost / Unit", "B11", 1.15, money4, "Synthetic"],
    ["Packaging Cost / Unit", "B12", 0.2, money4, "Synthetic"],
  ];
  inputs.forEach(([label, ref, value, format, note], index) => {
    const row = 4 + index;
    q.getCell(row, 1).value = label;
    inputCell(q, ref, value, format);
    if (note) noteCell(q, `C${row}`, note);
  });

  headerRow(q, 14, ["Line Item", "Cost / Unit", "Qty", "Amount"]);
  const items = [
    ["Paper", "B9"],
    ["Ink", "B10"],
    ["Finishing", "B11"],
    ["Packaging", "B12"],
  ];
  items.forEach(([label, unitRef], index) => {
    const row = 15 + index;
    q.getCell(row, 1).value = label;
    formulaCell(q, `B${row}`, unitRef, money4);
    formulaCell(q, `C${row}`, "$B$4", integer);
    formulaCell(q, `D${row}`, `ROUND(B${row}*C${row},2)`, money);
  });

  const rows = [
    [19, "Line Subtotal", "SUM(D15:D18)", money],
    [20, "Setup Fee", "B8", money],
    [21, "Subtotal Before Discount", "D19+D20", money],
    [22, "Volume Tier Rate", "VLOOKUP($B$4,'Tiered Rates'!$A$4:$B$7,2,TRUE)", percent],
    [23, "Volume Discount", "ROUND(D21*D22,2)", money],
    [24, "Urgency Surcharge Rate", "VLOOKUP($B$5,'Tax & Discounts'!$A$4:$B$6,2,FALSE)", percent],
    [25, "Urgency Surcharge", "ROUND((D21-D23)*D24,2)", money],
    [26, "Handling Fee", "IF(ISBLANK($B$6),0,$B$6)", money],
    [27, "Handling Status", 'IF(ISBLANK($B$6),"none","provided")', undefined],
    [28, "Coupon Applied", "MIN($B$7,D21-D23)", money],
    [29, "Pre-Tax Total", "D21-D23+D25+D26-D28", money],
    [30, "Tax Rate", "'Tax & Discounts'!$B$9", percent],
    [31, "Tax Amount", "ROUND(D29*D30,2)", money],
    [32, "Order Total", "ROUND(D29+D31,2)", money],
    [33, "Unit Margin", 'IFERROR(ROUND((D32-D19)/$B$4,2),"n/a")', undefined],
    [34, "Half-Cent Rounding Stress", "ROUND(D32*0.005,2)", money],
    [35, "Negative Half Rounding Stress", "ROUND((D21-D23)*-0.0125-2.5,2)", money],
    [36, "Effective Multiplier", "ROUND((1-D22)*(1+D24),4)", "0.0000"],
  ];
  rows.forEach(([row, label, formula, format]) => {
    q.getCell(row, 1).value = label;
    formulaCell(q, `D${row}`, formula, format);
  });
  noteCell(
    q,
    "A38",
    "Green cells are formulas. LibreOffice (Modal oracle) is the sole source of expected values; " +
      "the cached values in this file are previews only.",
  );
  setWidths(q, [34, 18, 10, 18, 40]);

  return { id: "b2b-print-quote-hero", filename: "b2b-print-quote-hero.xlsx", workbook: wb };
}

/* ------------------------------------------------------------------------- */
/* 8. Tiered sales commission                                                 */
/* ------------------------------------------------------------------------- */
async function buildSalesCommission() {
  const traps = [
    "VLOOKUP(...,TRUE) attainment tiers with a boundary row",
    "IFS ladder with an open-ended final branch",
    "ROUNDUP on commission and accelerator amounts",
    "INT/MOD quota-unit adjustments",
    "negative refund clawback floored at zero payout",
  ];
  const wb = prepareWorkbook({
    title: "Tiered Sales Commission",
    subject: "Clean-room SMB commission model with deliberate Excel traps",
    traps,
  });

  const rates = wb.addWorksheet("Rate Table");
  titleRow(rates, "Attainment tiers (ascending)", 4);
  headerRow(rates, 3, ["Attainment From", "Base Rate", "Accelerator Rate"]);
  const rateRows = [
    [0, 0.03, 0.04],
    [0.5, 0.05, 0.06],
    [1, 0.07, 0.09],
    [1.5, 0.09, 0.12],
  ];
  rateRows.forEach(([from, base, accel], index) => {
    const row = 4 + index;
    inputCell(rates, `A${row}`, from, percent);
    inputCell(rates, `B${row}`, base, percent);
    inputCell(rates, `C${row}`, accel, percent);
  });
  noteCell(rates, "A10", "Trap: exact tier boundaries (0.5, 1.0, 1.5) must resolve to the higher tier.");
  setWidths(rates, [18, 14, 20]);

  const rules = wb.addWorksheet("Quota Rules");
  titleRow(rules, "Quota rules", 2);
  inputCell(rules, "A3", "Minimum Margin for Accelerator");
  inputCell(rules, "B3", 0.25, percent);
  inputCell(rules, "A4", "Clawback Rate on Refunds");
  inputCell(rules, "B4", 0.5, percent);
  inputCell(rules, "A5", "Accelerator Cap");
  inputCell(rules, "B5", 2500, money);
  inputCell(rules, "A6", "Quota Units per Whole Unit");
  inputCell(rules, "B6", 1000, integer);
  setWidths(rules, [34, 16]);

  const c = wb.addWorksheet("Commission");
  titleRow(c, "Tiered Sales Commission — SMB rep payout", 3);
  headerRow(c, 3, ["Input", "Value", "Notes"]);
  const inputs = [
    ["Sales Amount", "B4", 48000, money],
    ["Quota Attainment", "B5", 0.92, percent],
    ["Deal Margin", "B6", 0.34, percent],
    ["Accelerator Eligible", "B7", true, undefined],
    ["Refund Amount", "B8", 0, money],
    ["Split Credit", "B9", 1, percent],
  ];
  inputs.forEach(([label, ref, value, format], index) => {
    c.getCell(4 + index, 1).value = label;
    inputCell(c, ref, value, format);
  });

  headerRow(c, 11, ["Metric", "Value"]);
  const rows = [
    [12, "Net Sales", "MAX(B4-B8,0)", money],
    [13, "Base Rate", "VLOOKUP(B5,'Rate Table'!$A$4:$B$7,2,TRUE)", percent],
    [14, "Accelerator Rate", "VLOOKUP(B5,'Rate Table'!$A$4:$C$7,3,TRUE)", percent],
    [15, "Margin Gate", 'IF(B6>=\'Quota Rules\'!$B$3,"open","closed")', undefined],
    [16, "Accelerator Applies", 'IF(AND(B7,B15="open"),TRUE(),FALSE())', undefined],
    [17, "Base Commission", "ROUNDUP(B12*B13,2)", money],
    [18, "Accelerator Commission", "IF(B16,MIN(ROUNDUP(B12*(B14-B13),2),'Quota Rules'!$B$5),0)", money],
    [19, "Gross Commission", "B17+B18", money],
    [20, "Split Credit Adjustment", "ROUND(B19*B9,2)", money],
    [21, "Refund Clawback", "ROUND(B8*B13*'Quota Rules'!$B$4,2)", money],
    [22, "Final Payout", "MAX(ROUND(B20-B21,2),0)", money],
    [23, "Tier Boundary Flag", 'IF(MOD(ROUND(B5*100,0),50)=0,"boundary","mid-tier")', undefined],
    [24, "Whole Quota Units", "INT(B12/'Quota Rules'!$B$6)", integer],
    [25, "Remainder Units", "MOD(B12,'Quota Rules'!$B$6)", money],
    [26, "Attainment Ladder", '_xlfn.IFS(B5>=1.5,"Elite",B5>=1,"On Quota",B5>=0.5,"Ramping",TRUE(),"Below")', undefined],
  ];
  rows.forEach(([row, label, formula, format]) => {
    c.getCell(row, 1).value = label;
    formulaCell(c, `B${row}`, formula, format);
  });
  noteCell(c, "A28", "Traps: boundary tiers, ROUNDUP, IFS, INT/MOD and a non-negative payout floor.");
  setWidths(c, [30, 22, 40]);

  return { id: "tiered-sales-commission", filename: "tiered-sales-commission.xlsx", workbook: wb };
}

/* ------------------------------------------------------------------------- */
/* 9. Freight zone / weight tariff                                            */
/* ------------------------------------------------------------------------- */
async function buildFreightTariff() {
  const traps = [
    "two-dimensional INDEX + MATCH by zone and weight band",
    "ROUNDUP volumetric weight before banding",
    "#N/A when billable weight exceeds the covered bands",
    "#DIV/0! on cost per kg when billable weight is zero",
    "boolean remote-area surcharge",
  ];
  const wb = prepareWorkbook({
    title: "Freight Zone & Weight Tariff",
    subject: "Clean-room shipping tariff with deliberate Excel traps",
    traps,
  });

  const matrix = wb.addWorksheet("Tariff Matrix");
  titleRow(matrix, "Tariff by max billable weight (kg) and zone", 6);
  headerRow(matrix, 3, ["Max Weight", "A", "B", "C", "D", "E"]);
  const bands = [
    [1, 8.5, 9.2, 10.1, 11.4, 13.0],
    [5, 14.0, 15.1, 16.8, 18.9, 21.5],
    [10, 22.5, 24.3, 27.0, 30.4, 34.6],
    [25, 38.0, 41.0, 45.5, 51.2, 58.3],
    [50, 62.5, 67.4, 74.8, 84.2, 95.9],
  ];
  bands.forEach((values, index) => {
    const row = 4 + index;
    values.forEach((value, col) => {
      inputCell(matrix, `${String.fromCharCode(65 + col)}${row}`, value, col === 0 ? integer : money);
    });
  });
  noteCell(
    matrix,
    "A11",
    "Coverage stops at 50 kg. Billable weight above 50 kg (or an unknown zone) returns #N/A by design.",
  );
  setWidths(matrix, [14, 10, 10, 10, 10, 10]);

  const s = wb.addWorksheet("Shipment");
  titleRow(s, "Freight quote — zone & weight tariff", 3);
  headerRow(s, 3, ["Input", "Value", "Notes"]);
  const inputs = [
    ["Zone", "B4", "C", undefined, "A–E only; unknown zones return #N/A"],
    ["Actual Weight (kg)", "B5", 12.4, decimal],
    ["Length (cm)", "B6", 40, integer],
    ["Width (cm)", "B7", 30, integer],
    ["Height (cm)", "B8", 25, integer],
    ["Volumetric Divisor", "B9", 5000, integer],
    ["Fuel Surcharge", "B10", 0.12, percent],
    ["Remote Area", "B11", false, undefined],
  ];
  inputs.forEach(([label, ref, value, format, note], index) => {
    const row = 4 + index;
    s.getCell(row, 1).value = label;
    inputCell(s, ref, value, format);
    if (note) noteCell(s, `C${row}`, note);
  });

  headerRow(s, 13, ["Metric", "Value"]);
  const rows = [
    [14, "Volumetric Weight", "ROUNDUP(B6*B7*B8/B9,1)", decimal],
    [15, "Billable Weight", "MAX(B5,B14)", decimal],
    [16, "Matched Weight Band", "VLOOKUP(B15,'Tariff Matrix'!$A$4:$A$8,1,TRUE)", decimal],
    [17, "Zone Column Index", "MATCH(B4,'Tariff Matrix'!$B$3:$F$3,0)", integer],
    [18, "Base Tariff", "INDEX('Tariff Matrix'!$B$4:$F$8,MATCH(B15,'Tariff Matrix'!$A$4:$A$8,1),B17)", money],
    [19, "Remote Surcharge", "IF(B11,ROUND(B18*0.35,2),0)", money],
    [20, "Fuel Surcharge", "ROUND((B18+B19)*B10,2)", money],
    [21, "Total Freight", "ROUND(B18+B19+B20,2)", money],
    [22, "Cost per Billable Kg", 'IFERROR(ROUND(B21/B15,2),"n/a")', undefined],
    [23, "Band Status", 'IF(ISNA(B16),"out-of-coverage","within-coverage")', undefined],
    [24, "Coverage Status", 'IF(ISERROR(B18),"OUT OF COVERAGE","COVERED")', undefined],
    [25, "Dimensional Factor", "ROUND(B14/B5,2)", decimal],
  ];
  rows.forEach(([row, label, formula, format]) => {
    s.getCell(row, 1).value = label;
    formulaCell(s, `B${row}`, formula, format);
  });
  noteCell(
    s,
    "A27",
    "Trap: 2-D INDEX/MATCH, ROUNDUP volumetric weight, #N/A outside coverage and #DIV/0! at zero weight.",
  );
  setWidths(s, [26, 20, 44]);

  return { id: "freight-zone-weight-tariff", filename: "freight-zone-weight-tariff.xlsx", workbook: wb };
}

/* ------------------------------------------------------------------------- */
/* 10. Loan amortization schedule                                             */
/* ------------------------------------------------------------------------- */
async function buildLoanAmortization() {
  const traps = [
    "PMT with a 0% annual rate",
    "ROUND on every schedule row",
    "IFERROR guarding division by zero",
    "clamped ending balance and final payment",
    "12-row amortization chain",
  ];
  const wb = prepareWorkbook({
    title: "Loan Amortization Schedule",
    subject: "Clean-room loan calculator with deliberate Excel traps",
    traps,
  });

  const assumptions = wb.addWorksheet("Assumptions");
  titleRow(assumptions, "Loan assumptions", 2);
  inputCell(assumptions, "A3", "Payments per Year");
  inputCell(assumptions, "B3", 12, integer);
  inputCell(assumptions, "A4", "Rounding Decimals");
  inputCell(assumptions, "B4", 2, integer);
  inputCell(assumptions, "A5", "Schedule Months");
  inputCell(assumptions, "B5", 12, integer);
  noteCell(assumptions, "A7", "The schedule shows the first 12 months; the term may be longer.");
  setWidths(assumptions, [24, 14]);

  const loan = wb.addWorksheet("Loan");
  titleRow(loan, "Loan calculator", 3);
  headerRow(loan, 3, ["Input", "Value", "Notes"]);
  const inputs = [
    ["Principal", "B4", 25000, money],
    ["Annual Rate", "B5", 0.065, percent],
    ["Term Months", "B6", 36, integer],
    ["Extra Monthly Payment", "B7", 0, money],
  ];
  inputs.forEach(([label, ref, value, format], index) => {
    loan.getCell(4 + index, 1).value = label;
    inputCell(loan, ref, value, format);
  });

  headerRow(loan, 10, ["Metric", "Value"]);
  const rows = [
    [11, "Periodic Rate", "B5/'Assumptions'!$B$3", "0.000000"],
    [12, "Monthly Payment", 'ROUND(IFERROR(PMT(B11,B6,-B4),0),2)', money],
    [13, "Total Scheduled Payments", "ROUND(B12*B6,2)", money],
    [14, "Total Interest", "ROUND(B13-B4,2)", money],
    [15, "Monthly Payment with Extra", "B12+B7", money],
    [16, "First Month Interest", "ROUND(B4*B11,2)", money],
    [17, "First Month Principal", "ROUND(B15-B16,2)", money],
    [18, "First Month Ending Balance", "MAX(ROUND(B4-B17,2),0)", money],
    [19, "Average Interest per Month", 'IFERROR(ROUND(B14/B6,2),"n/a")', undefined],
    [20, "Payment-to-Principal Ratio", 'IFERROR(ROUND(B12/B4,4),"n/a")', "0.0000"],
    [21, "Zero-Rate Check", 'IF(B11=0,"zero-rate","amortizing")', undefined],
  ];
  rows.forEach(([row, label, formula, format]) => {
    loan.getCell(row, 1).value = label;
    formulaCell(loan, `B${row}`, formula, format);
  });
  noteCell(
    loan,
    "A23",
    "Trap: PMT must still work when the rate is exactly 0; IFERROR protects the ratio metrics.",
  );
  setWidths(loan, [30, 20, 46]);

  const schedule = wb.addWorksheet("Schedule");
  titleRow(schedule, "Amortization schedule — first 12 months", 6);
  headerRow(schedule, 3, ["Month", "Opening Balance", "Interest", "Principal", "Payment", "Ending Balance"]);
  for (let month = 1; month <= 12; month += 1) {
    const row = 3 + month;
    const prevEnd = month === 1 ? "Loan!$B$4" : `F${row - 1}`;
    inputCell(schedule, `A${row}`, month, integer);
    formulaCell(schedule, `B${row}`, prevEnd, money);
    formulaCell(schedule, `C${row}`, `ROUND(B${row}*Loan!$B$11,2)`, money);
    formulaCell(schedule, `D${row}`, `ROUND(MIN(Loan!$B$15-C${row},B${row}),2)`, money);
    formulaCell(schedule, `E${row}`, `ROUND(C${row}+D${row},2)`, money);
    formulaCell(schedule, `F${row}`, `MAX(ROUND(B${row}-D${row},2),0)`, money);
  }
  setWidths(schedule, [8, 18, 14, 14, 14, 18]);

  return { id: "loan-amortization-schedule", filename: "loan-amortization-schedule.xlsx", workbook: wb };
}

async function main() {
  await mkdir(workbooksDir, { recursive: true });
  const raw = process.argv.includes("--raw");
  const staging = await mkdtemp(join(tmpdir(), "cellproof-author-"));
  const recalcOut = join(staging, "recalc");
  await mkdir(recalcOut, { recursive: true });
  const builders = [buildPrintQuote, buildSalesCommission, buildFreightTariff, buildLoanAmortization];
  const report = [];
  try {
    for (const build of builders) {
      const { id, filename, workbook } = await build();
      const rawPath = join(staging, filename);
      await writeFile(rawPath, Buffer.from(await workbook.xlsx.writeBuffer()));

      let finalPath = rawPath;
      if (!raw) {
        // Local LibreOffice only fills cached preview values; the Modal oracle
        // (LibreOffice 25.2.x) recalculates every benchmark case and stays the
        // sole source of expected values. If soffice is unavailable, fail loudly
        // instead of committing a workbook whose previews would be blank.
        try {
          execFileSync(
            "soffice",
            ["--headless", "--calc", "--convert-to", "xlsx", "--outdir", recalcOut, rawPath],
            { stdio: "ignore", timeout: 120_000 },
          );
        } catch (error) {
          throw new Error(
            `soffice recalculation failed (${String(error)}). Install LibreOffice or pass --raw; ` +
              "raw workbooks have no cached preview values.",
          );
        }
        finalPath = join(recalcOut, filename);
      }

      const bytes = await readFile(finalPath);
      await writeFile(join(workbooksDir, filename), bytes);
      const hash = sha256(bytes);
      report.push({
        id,
        filename,
        sha256: hash,
        bytes: bytes.byteLength,
        license: LICENSE,
        authoredAt: AUTHORED_AT,
        recalculatedWith: raw ? null : "local LibreOffice (preview cache only)",
      });
      console.log(`wrote ${filename} (${bytes.byteLength} bytes) sha256=${hash}`);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await writeFile(
    join(workbooksDir, "_authored-report.json"),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), license: LICENSE, files: report }, null, 2)}\n`,
  );
  console.log("\nAuthored workbook hashes written to workbooks/_authored-report.json");
}

await main();
