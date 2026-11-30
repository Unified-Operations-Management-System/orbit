import type { components } from "@orbit/api-client";
import { useQueryClient } from "@tanstack/react-query";

import { $api } from "@/lib/api";

// UC-CA-13 Record Goods Receipt on the Go API (/cost/receiving, /cost/shipments/{id}/receipt).
// The receiving view carries no prices: supervisors count goods without seeing costs.
export type ReceivableShipment = components["schemas"]["ReceivingShipment"];
export type ReceivableLine = components["schemas"]["ReceivingLine"];
export type GoodsReceipt = components["schemas"]["GoodsReceipt"];
export type NewReceiptLine = components["schemas"]["NewReceiptLine"];

/** Shipments at the dock, to receive and already received. */
export function useReceivingShipments() {
  return $api.useQuery("get", "/cost/receiving");
}

/** Records a receipt, then refetches the dock list and any cost screens. */
export function useRecordReceipt() {
  const qc = useQueryClient();
  return $api.useMutation("post", "/cost/shipments/{shipmentId}/receipt", {
    onSuccess: () => qc.invalidateQueries({ predicate: (q) => JSON.stringify(q.queryKey).includes("/cost/") }),
  });
}

/**
 * RULE-CA-16: a receipt more than 2% away from what was shipped is flagged for the
 * bookkeeper. Mirrors the API (domain.IsDiscrepancy) so the warning shows while typing;
 * the API has the final say.
 */
export const DISCREPANCY_PERCENT = 2;

export function isDiscrepancy(received: number, shipped: number) {
  if (shipped <= 0) return received !== 0;
  return Math.abs(received - shipped) * 100 > DISCREPANCY_PERCENT * shipped;
}
