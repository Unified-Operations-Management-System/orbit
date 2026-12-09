import type { components } from "@orbit/api-client";
import { useQueryClient } from "@tanstack/react-query";

// HR Time and Attendance on the Go API (/hr/*). Types come from the OpenAPI contract.
export type Shift = components["schemas"]["Shift"];
export type TimeOff = components["schemas"]["TimeOff"];
export type TimeOffStatus = components["schemas"]["TimeOffStatus"];
export type TimeOffKind = TimeOff["kind"];
export const timeOffKinds: TimeOffKind[] = ["Vacation", "Sick", "Personal"];
export type Availability = components["schemas"]["Availability"];
export type DayAvailability = components["schemas"]["DayAvailability"];
export type LeaveBalance = components["schemas"]["LeaveBalance"];
export type ShiftSwap = components["schemas"]["ShiftSwap"];
export type TimeEntry = components["schemas"]["TimeEntry"];
export type TimeCorrection = components["schemas"]["TimeCorrection"];
export type Timecard = components["schemas"]["Timecard"];
export type ClockStatus = components["schemas"]["ClockStatus"];
export type PayPeriod = components["schemas"]["PayPeriod"];
export type PayStatement = components["schemas"]["PayStatement"];
export type TaxSummary = components["schemas"]["TaxSummary"];

export { problemMessage } from "@/lib/problem";

/** After a punch or a correction, refetch every HR screen (status, schedule, timecard). */
export function useRefreshHr() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => JSON.stringify(q.queryKey).includes("/hr/") });
}
