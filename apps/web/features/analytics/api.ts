import type { components, Problem } from "@orbit/api-client";

// Cost Analytics types from the API contract (packages/api-spec, tag "cost"). The landed
// cost arrives already calculated by the Go API (UC-CA-15); the web app only displays it.
type S = components["schemas"];
export type CurrencyCode = S["CurrencyCode"];
export type AllocationMethod = S["AllocationMethod"];
export type CostingStatus = S["CostingStatus"];
export type PurchaseOrderStatus = S["PurchaseOrderStatus"];
export type ChargeType = S["ChargeType"];
export type Supplier = S["Supplier"];
export type Item = S["Item"];
export type ExchangeRate = S["ExchangeRate"];
export type PurchaseOrder = S["PurchaseOrder"];
export type Shipment = S["Shipment"];
export type ShipmentCharge = S["ShipmentCharge"];
export type LandedCostLine = S["LandedCostLine"];
export type CostAnalysis = S["CostAnalysis"];
export type ItemLandedCost = S["ItemLandedCost"];

export const chargeTypeLabels: Record<ChargeType, string> = {
  freight: "Ocean freight",
  insurance: "Marine insurance",
  duty: "Customs duty",
  brokerage: "Customs brokerage",
  port: "Port and terminal fees",
  drayage: "Drayage",
  delivery: "Delivery",
  "supplier-credit": "Supplier credit",
  other: "Other",
};

/** What still keeps a landed cost provisional (RULE-CA-11), as the API reports it, in words. */
export const missingLabels: Record<Shipment["missingForFinal"][number], string> = {
  "settlement-rate": "settlement exchange rate",
  "charges-complete": "charges not yet marked complete",
};

export const missingForFinal = (s: Shipment) => s.missingForFinal.map((m) => missingLabels[m]);

/** First field error, else the problem's detail. */
export const problemMessage = (p: Problem | undefined) => p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";
