"use client";

import Link from "next/link";
import { notFound } from "next/navigation";
import { useState } from "react";
import { Button, buttonClass, DataTable } from "@/components/ui";
import { centsToAmount, formatDate, formatMoney, formatQuantity, toCents } from "../format";
import type { PurchaseOrder } from "../api";
import { useCost } from "../cost-data";
import { RecordShipmentForm, remainingToShip } from "./record-shipment";
import {
  AnalyticsPage,
  CostingStatusMark,
  PurchaseOrderStatusMark,
  Section,
  linkClass,
  numClass,
  tableClass,
  tdClass,
  thClass,
} from "./ui";

function orderTotal(po: PurchaseOrder) {
  const cents = po.lines.reduce((sum, l) => sum + l.quantity * (toCents(l.unitPrice) ?? 0), 0);
  return centsToAmount(cents);
}

const newOrderLink = (
  <Link href="/analytics/purchase-orders/new" className={buttonClass()}>
    New purchase order
  </Link>
);

// W-CA-02: purchase order list (UC-CA-11 step 1).
export function PurchaseOrderList() {
  const { purchaseOrders: orders, suppliers } = useCost();

  return (
    <AnalyticsPage
      title="Purchase orders"
      description="Every purchase starts here. Charges and receipts are recorded against the order's shipments."
      actions={newOrderLink}
    >
      <DataTable
        rows={orders}
        rowKey={(po) => po.id}
        empty="No purchase orders yet."
        columns={[
          {
            key: "number",
            header: "Number",
            render: (po) => (
              <Link className={linkClass} href={`/analytics/purchase-orders/${po.id}`}>
                {po.number}
              </Link>
            ),
          },
          { key: "supplier", header: "Supplier", render: (po) => suppliers.find((s) => s.id === po.supplierId)?.name },
          { key: "ordered", header: "Ordered", render: (po) => formatDate(po.orderDate) },
          { key: "expected", header: "Expected", render: (po) => (po.expectedDelivery ? formatDate(po.expectedDelivery) : "—") },
          { key: "status", header: "Status", render: (po) => <PurchaseOrderStatusMark status={po.status} /> },
          {
            key: "total",
            header: "Total",
            align: "right",
            render: (po) => <span className="tabular-nums">{formatMoney(orderTotal(po), po.currency)}</span>,
          },
        ]}
      />
    </AnalyticsPage>
  );
}

// Purchase order detail (UC-CA-11 step 10, and the entry point to UC-CA-12 step 1).
export function PurchaseOrderDetail({ id }: { id: string }) {
  const cost = useCost();
  const [recording, setRecording] = useState(false);
  const po = cost.getPurchaseOrder(id);
  if (!po) notFound();

  const supplier = cost.suppliers.find((s) => s.id === po.supplierId);
  const items = cost.items;
  const shipments = cost.getShipmentsForPurchaseOrder(po.id);
  const left = remainingToShip(po, shipments);
  const unitsLeft = Object.values(left).reduce((a, b) => a + Math.max(b, 0), 0);
  const canShip = po.status === "open" && unitsLeft > 0;

  return (
    <AnalyticsPage
      back={{ href: "/analytics/purchase-orders", label: "Purchase orders" }}
      title={po.number}
      status={<PurchaseOrderStatusMark status={po.status} />}
      description={`${supplier?.name} · ${supplier?.country} · ${supplier?.paymentTerms}`}
    >
      <dl className="grid gap-4 sm:grid-cols-4">
        <Field label="Ordered" value={formatDate(po.orderDate)} />
        <Field label="Expected delivery" value={po.expectedDelivery ? formatDate(po.expectedDelivery) : "Not set (draft)"} />
        <Field label="Currency" value={po.currency} />
        <Field
          label="Provisional rate"
          value={po.provisionalRate ? `1 ${po.currency} = ${po.provisionalRate} CAD (order date)` : "Not needed (CAD)"}
        />
      </dl>

      <Section title="Lines">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Item</th>
              <th className={`${thClass} ${numClass}`}>Quantity</th>
              <th className={`${thClass} ${numClass}`}>Unit price</th>
              <th className={`${thClass} ${numClass}`}>Line total</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((line) => {
              const item = items.find((i) => i.id === line.itemId);
              return (
                <tr key={line.id}>
                  <td className={tdClass}>
                    {item?.name} <span className="text-muted">({item?.unit})</span>
                  </td>
                  <td className={`${tdClass} ${numClass}`}>{formatQuantity(line.quantity)}</td>
                  <td className={`${tdClass} ${numClass}`}>{formatMoney(line.unitPrice, po.currency)}</td>
                  <td className={`${tdClass} ${numClass}`}>
                    {formatMoney(centsToAmount(line.quantity * (toCents(line.unitPrice) ?? 0)), po.currency)}
                  </td>
                </tr>
              );
            })}
            <tr>
              <td className="border-t-2 border-ink py-3 font-bold" colSpan={3}>
                Total
              </td>
              <td className={`border-t-2 border-ink py-3 font-bold ${numClass}`}>{formatMoney(orderTotal(po), po.currency)}</td>
            </tr>
          </tbody>
        </table>
      </Section>

      <Section title="Shipments">
        {shipments.length === 0 && !recording ? (
          <p className="text-muted">
            {po.status === "draft"
              ? "A draft can't be shipped. Open the order once it's sent to the supplier."
              : "No shipment yet. When the supplier ships, record it here, then add its charges (UC-CA-12)."}
          </p>
        ) : shipments.length === 0 ? null : (
          <ul className="flex flex-col border-t-2 border-ink">
            {shipments.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 border-b border-line py-3">
                <Link className={linkClass} href={`/analytics/shipments/${s.id}`}>
                  {s.reference}
                </Link>
                <span className="text-sm text-muted">
                  {s.carrier} · arrival {formatDate(s.expectedArrival)}
                </span>
                <span className="ml-auto">
                  <CostingStatusMark status={s.costingStatus} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {recording ? (
          <div className="mt-4 border-t-2 border-ink pt-4">
            <h3 className="mb-3 text-lg font-bold">Record a shipment</h3>
            <RecordShipmentForm po={po} shipments={shipments} onCancel={() => setRecording(false)} />
          </div>
        ) : canShip ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button onClick={() => setRecording(true)}>Record shipment</Button>
            {shipments.length > 0 && <span className="text-sm text-muted">{formatQuantity(unitsLeft)} unit(s) still to ship on this order.</span>}
          </div>
        ) : po.status === "open" && shipments.length > 0 ? (
          <p className="mt-3 text-sm text-muted">Everything on this order has been shipped.</p>
        ) : null}
      </Section>
    </AnalyticsPage>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs font-bold uppercase tracking-[0.12em] text-muted">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
