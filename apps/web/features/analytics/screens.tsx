"use client";

// The area's screens, each wrapped so it loads its data from the Go API first (cost-data.tsx).
import { AnalyticsOverview as Overview } from "./components/analytics-overview";
import { CostAnalysisScreen } from "./components/cost-analysis";
import { NewPurchaseOrder as NewOrder } from "./components/new-purchase-order";
import { PurchaseOrderDetail as OrderDetail, PurchaseOrderList as OrderList } from "./components/purchase-orders";
import { ShipmentCosts as Costs, ShipmentLandedCost as LandedCost, ShipmentList as Shipments } from "./components/shipments";
import { withCostData } from "./cost-data";

export const AnalyticsOverview = withCostData(Overview);
export const PurchaseOrderList = withCostData(OrderList);
export const PurchaseOrderDetail = withCostData(OrderDetail);
export const NewPurchaseOrder = withCostData(NewOrder);
export const ShipmentList = withCostData(Shipments);
export const ShipmentCosts = withCostData(Costs);
export const ShipmentLandedCost = withCostData(LandedCost);
// Loads its own analysis from the API (GET /cost/analysis), so it skips the area-wide data.
export const CostAnalysis = CostAnalysisScreen;
