import type { components, Problem } from "@orbit/api-client";

// HR Management types from the API contract (packages/api-spec, tag "hr").
export type TimeCorrection = components["schemas"]["TimeCorrection"];
export type CorrectionStatus = components["schemas"]["TimeCorrectionStatus"];
export type HrEmployee = components["schemas"]["HrEmployee"];
export type PayPeriod = components["schemas"]["PayPeriod"];
export type Timecard = components["schemas"]["Timecard"];
export type Shift = components["schemas"]["Shift"];
export type Schedule = components["schemas"]["Schedule"];
export type TimeOff = components["schemas"]["TimeOff"];
export type TimeOffStatus = components["schemas"]["TimeOffStatus"];
export type TimeOffKind = TimeOff["kind"];
export type Availability = components["schemas"]["Availability"];
export type DayAvailability = components["schemas"]["DayAvailability"];
export type LeaveBalance = components["schemas"]["LeaveBalance"];
export type ShiftSwap = components["schemas"]["ShiftSwap"];
export type SwapCandidate = components["schemas"]["SwapCandidate"];
export type SwapStatus = components["schemas"]["SwapStatus"];
export type PayRate = components["schemas"]["PayRate"];
export type PayrollRun = components["schemas"]["PayrollRun"];
export type PayStatement = components["schemas"]["PayStatement"];
export type TaxSummary = components["schemas"]["TaxSummary"];

export const correctionStatuses: CorrectionStatus[] = ["Pending", "Approved", "Rejected", "Withdrawn"];
export const timeOffStatuses: TimeOffStatus[] = ["Pending", "Approved", "Rejected", "Withdrawn"];
export const timeOffKinds: TimeOffKind[] = ["Vacation", "Sick", "Personal"];

/** First field error, else the problem's detail, as a sentence. */
export const problemMessage = (p: Problem | undefined) => {
  const m = p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";
  return m.charAt(0).toUpperCase() + m.slice(1);
};
