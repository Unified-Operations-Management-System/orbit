"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, Button, DateInput, Input } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders } from "@/lib/role";
import { problemMessage, type PurchaseOrder, type Shipment } from "../api";
import { useCost } from "../cost-data";
import { formatQuantity } from "../format";
import { numClass, tableClass, tdClass, thClass } from "./ui";

// UC-CA-12 steps 1–3 and extension 2a: the bookkeeper records a shipment on an open purchase
// order. Quantities start at what is still to ship; lowering one leaves the rest on the order.
// The API applies the same rules and has the final say. After saving, the bookkeeper lands on
// the shipment to add its charges (steps 4–5).

/** How much of each order line is not on a shipment yet, by order line id. */
export function remainingToShip(po: PurchaseOrder, shipments: Shipment[]) {
  const left = Object.fromEntries(po.lines.map((l) => [l.id, l.quantity]));
  for (const s of shipments) for (const l of s.lines) left[l.purchaseOrderLineId] -= l.quantityShipped;
  return left;
}

const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : null);

export function RecordShipmentForm({ po, shipments, onCancel }: { po: PurchaseOrder; shipments: Shipment[]; onCancel: () => void }) {
  const cost = useCost();
  const router = useRouter();
  const left = remainingToShip(po, shipments);
  const open = po.lines.filter((l) => left[l.id] > 0);

  const [carrier, setCarrier] = useState("");
  const [reference, setReference] = useState("");
  const [arrival, setArrival] = useState(po.expectedDelivery ?? "");
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(open.map((l) => [l.id, String(left[l.id])])));
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [apiError, setApiError] = useState<string>();

  const lineError = (id: string) => {
    const q = whole(quantities[id] ?? "");
    if (q === null) return "Enter a whole number.";
    if (q > left[id]) return `Only ${formatQuantity(left[id])} left to ship.`;
    return undefined;
  };
  const problems = [
    !carrier.trim() && "Enter the carrier.",
    !reference.trim() && "Enter the shipment reference.",
    !arrival && "Enter the expected arrival date.",
    arrival && arrival < po.orderDate && "A shipment can't arrive before the order date.",
    open.some((l) => lineError(l.id)) && "Fix the quantities marked below.",
    open.every((l) => !whole(quantities[l.id] ?? "")) && "Ship at least one unit.",
  ].filter((p): p is string => !!p);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (problems.length > 0 || saving) return;
    setSaving(true);
    const { data, error } = await browserApi.POST("/cost/shipments", {
      headers: authHeaders(cost.role),
      body: {
        purchaseOrderId: po.id,
        carrier: carrier.trim(),
        reference: reference.trim(),
        expectedArrival: arrival,
        lines: open.map((l) => ({ purchaseOrderLineId: l.id, quantity: whole(quantities[l.id]) ?? 0 })),
      },
    });
    setSaving(false);
    if (error) return setApiError(problemMessage(error));
    cost.reload();
    router.push(`/analytics/shipments/${data.id}`);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Input label="Carrier" placeholder="e.g. Maersk" value={carrier} onChange={(e) => setCarrier(e.target.value)} error={attempted && !carrier.trim() ? "Enter the carrier." : undefined} />
        <Input
          label="Reference"
          hint="Container, bill of lading or delivery number"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          error={attempted && !reference.trim() ? "Enter the shipment reference." : undefined}
        />
        <DateInput label="Expected arrival" value={arrival} onChange={setArrival} min={po.orderDate} error={attempted && !arrival ? "Enter the expected arrival date." : undefined} />
      </div>

      <table className={tableClass}>
        <thead>
          <tr>
            <th className={thClass}>Item</th>
            <th className={`${thClass} ${numClass}`}>Ordered</th>
            <th className={`${thClass} ${numClass}`}>Left to ship</th>
            <th className={`${thClass} ${numClass}`}>On this shipment</th>
          </tr>
        </thead>
        <tbody>
          {open.map((l) => {
            const item = cost.items.find((i) => i.id === l.itemId);
            const err = attempted ? lineError(l.id) : undefined;
            return (
              <tr key={l.id}>
                <td className={tdClass}>
                  {item?.name} <span className="text-muted">({item?.unit})</span>
                </td>
                <td className={`${tdClass} ${numClass}`}>{formatQuantity(l.quantity)}</td>
                <td className={`${tdClass} ${numClass}`}>{formatQuantity(left[l.id])}</td>
                <td className={`${tdClass} w-40`}>
                  <Input
                    label="Quantity"
                    inputMode="numeric"
                    className="text-right"
                    value={quantities[l.id] ?? ""}
                    onChange={(e) => setQuantities({ ...quantities, [l.id]: e.target.value })}
                    error={err}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-sm text-muted">Ship less than what&apos;s left and the rest stays open on the order for a later shipment.</p>

      {attempted && problems.length > 0 && (
        <Alert tone="error" title="Fix these before saving">
          <ul className="list-disc pl-5 text-sm">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      )}
      {apiError && <Alert tone="error" title="Shipment not recorded">{apiError}</Alert>}

      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Record shipment"}
        </Button>
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
