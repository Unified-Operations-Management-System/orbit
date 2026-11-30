"use client";

import { useCost } from "../cost-data";
import { PurchaseOrderForm } from "./purchase-order-form";
import { AnalyticsPage } from "./ui";

// W-CA-03 wrapper: hands the lists the form needs (from the API) to the form.
export function NewPurchaseOrder() {
  const { suppliers, items, rates, purchaseOrders } = useCost();
  const lastNumber = Math.max(1000, ...purchaseOrders.map((po) => Number(po.number.replace("PO-", "")) || 0));

  return (
    <AnalyticsPage
      back={{ href: "/analytics/purchase-orders", label: "Purchase orders" }}
      title="New purchase order"
      description="Record what you're buying, from whom and at what price. Freight, duty and other charges are added to the shipment later."
    >
      <PurchaseOrderForm
        suppliers={suppliers}
        items={items}
        nextNumber={`PO-${lastNumber + 1}`}
        rates={Object.fromEntries(rates.map((r) => [r.currency, r.rate]))}
      />
    </AnalyticsPage>
  );
}
