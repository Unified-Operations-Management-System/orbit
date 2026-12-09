"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert, Button, buttonClass, EmptyState, StatCard, Tabs } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { chargeTypeLabels, problemMessage, type CostAnalysis, type ItemLandedCost } from "../api";
import { formatDate, formatMoney, formatPercent, formatQuantity, formatUnitCost } from "../format";
import { AnalyticsPage, CostingStatusMark, linkClass, numClass, PageSkeleton, Section, tableClass, tdClass, thClass } from "./ui";

// W-CA-06 for UC-CA-61 Analyze Landed Cost. Every figure is calculated by the Go API in exact
// decimals (RULE-CA-19, RULE-CA-20); this screen only arranges and formats them.

type Scope = "all" | "final";
type Load = { status: "loading" } | { status: "ready"; data: CostAnalysis } | { status: "failed"; message: string; forbidden: boolean };

function useCostAnalysis(scope: Scope): Load {
  const { role } = useRole();
  const [load, setLoad] = useState<Load & { key?: string }>({ status: "loading" });
  const key = `${role}:${scope}`;

  // Results are applied in the promise callback, and dropped if the role or scope changed.
  useEffect(() => {
    if (!role) return;
    let live = true;
    browserApi
      .GET("/cost/analysis", { headers: authHeaders(role), params: { query: { finalOnly: scope === "final" } } })
      .then(
        ({ data, error, response }) => {
          if (!live) return;
          if (data) setLoad({ status: "ready", data, key });
          else setLoad({ status: "failed", message: problemMessage(error), forbidden: response.status === 403, key });
        },
        () => live && setLoad({ status: "failed", message: "The Orbit API isn't reachable. Is it running on port 8080?", forbidden: false, key }),
      );
    return () => {
      live = false;
    };
  }, [role, scope, key]);

  return load.key === key ? load : { status: "loading" };
}

export function CostAnalysisScreen() {
  const { role, ready } = useRole();
  const [scope, setScope] = useState<Scope>("all");
  const [selected, setSelected] = useState<string>();
  const load = useCostAnalysis(scope);

  const frame = (body: React.ReactNode) => (
    <AnalyticsPage
      title="Landed cost analysis"
      description="What each material really costs once it reaches the warehouse, compared with what the supplier was paid. Damaged and rejected goods are spread over the usable units, so losses on arrival show up here."
    >
      {body}
    </AnalyticsPage>
  );

  if (ready && !role) return frame(<Alert tone="info" title="Sign in to see cost analytics." />);
  if (load.status === "failed")
    return frame(
      load.forbidden ? (
        <Alert tone="warning" title="Your role can't see costs.">
          <span className="text-sm">The owner grants this under Organization → Roles and permissions (“View costs”).</span>
        </Alert>
      ) : (
        <Alert tone="error" title="Couldn't load the analysis">
          <span className="text-sm">{load.message}</span>
        </Alert>
      ),
    );

  const tabs = (
    <Tabs
      tabs={[
        { id: "all", label: "All shipments" },
        { id: "final", label: "Final only" },
      ]}
      value={scope}
      onChange={(id) => setScope(id as Scope)}
    />
  );
  if (load.status === "loading") return frame(<>{tabs}<PageSkeleton /></>);

  const a = load.data;
  if (a.shipments === 0)
    return frame(
      <>
        {tabs}
        {scope === "final" ? (
          <EmptyState
            area="analytics"
            title="No shipment is final yet"
            body="A landed cost becomes final once its charges are marked complete and, for a foreign purchase, the settlement rate is recorded."
            action={<Button variant="secondary" onClick={() => setScope("all")}>Show all shipments</Button>}
          />
        ) : (
          <EmptyState
            area="analytics"
            title="No shipments yet"
            body="The analysis appears once the first purchase order has a shipment."
            action={<Link href="/analytics/purchase-orders/new" className={buttonClass()}>New purchase order</Link>}
          />
        )}
      </>,
    );

  const charges = (Number(a.landedCostCad) - Number(a.purchaseValueCad)).toFixed(2);
  const chosen = a.items.find((i) => rowKey(i) === selected) ?? a.items[0];

  return frame(
    <>
      {tabs}
      {a.provisionalIncluded > 0 && (
        <Alert tone="info" title={`${a.provisionalIncluded} of ${a.shipments} shipments are still provisional`}>
          <span className="text-sm">Their figures can change when the remaining charges or the settlement rate arrive. Choose “Final only” to leave them out.</span>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Landed cost" value={formatMoney(a.landedCostCad)} accent="red" />
        <StatCard label="Paid to suppliers" value={formatMoney(a.purchaseValueCad)} accent="ink" />
        <StatCard label="Charges on top" value={formatPercent(charges, a.purchaseValueCad)} accent="yellow" />
        <StatCard label="Shipments" value={String(a.shipments)} accent="blue" />
      </div>

      <Section title="Where the landed cost goes">
        <ul className="flex flex-col gap-4">
          <ShareRow label="Purchase price" amount={a.purchaseValueCad} total={a.landedCostCad} />
          {a.charges.map((c) => (
            <ShareRow key={c.type} label={chargeTypeLabels[c.type]} amount={c.amount} total={a.landedCostCad} />
          ))}
        </ul>
      </Section>

      <Section title="Landed cost per unit by item and supplier">
        <div className="overflow-x-auto">
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Item</th>
                <th className={thClass}>Supplier</th>
                <th className={`${thClass} ${numClass}`}>Shipments</th>
                <th className={`${thClass} ${numClass}`}>Units</th>
                <th className={`${thClass} ${numClass}`}>Paid per unit</th>
                <th className={`${thClass} ${numClass}`}>Landed per unit</th>
                <th className={`${thClass} ${numClass}`}>Uplift</th>
              </tr>
            </thead>
            <tbody>
              {a.items.map((i) => {
                const isSelected = chosen && rowKey(i) === rowKey(chosen);
                return (
                  <tr key={rowKey(i)} className={isSelected ? "bg-surface" : undefined}>
                    <td className={tdClass}>
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setSelected(rowKey(i))}
                        className={`text-left font-bold underline decoration-2 underline-offset-2 hover:text-red ${isSelected ? "decoration-red" : ""}`}
                      >
                        {i.itemName}
                      </button>
                      <div className="text-sm text-muted">{i.unit}</div>
                    </td>
                    <td className={tdClass}>{i.supplierName}</td>
                    <td className={`${tdClass} ${numClass}`}>{i.shipments}</td>
                    <td className={`${tdClass} ${numClass}`}>
                      {formatQuantity(i.units)}
                      {i.awaitingReceipt && <div className="text-sm text-muted">incl. awaiting receipt</div>}
                    </td>
                    <td className={`${tdClass} ${numClass}`}>{formatUnitCost(i.purchasePerUnit)}</td>
                    <td className={`${tdClass} ${numClass} font-bold`}>
                      {i.landedPerUnit ? formatUnitCost(i.landedPerUnit) : <span className="text-red">Nothing usable arrived</span>}
                      {i.provisional && <div className="text-sm font-normal text-muted">provisional</div>}
                    </td>
                    <td className={`${tdClass} ${numClass} font-bold`}>{i.upliftPercent ? `+${i.upliftPercent}%` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-muted">
          Uplift is how much more each usable unit costs than its purchase price: freight, duty and the other charges, plus goods lost on arrival (RULE-CA-20).
        </p>
      </Section>

      {chosen && <ItemHistory item={chosen} />}
    </>,
  );
}

const rowKey = (i: ItemLandedCost) => `${i.itemId}:${i.supplierId}`;

/** UC-CA-61 steps 5–6: one item's landed cost per unit, shipment by shipment. */
function ItemHistory({ item }: { item: ItemLandedCost }) {
  return (
    <Section accent="red" title={`${item.itemName} from ${item.supplierName}, shipment by shipment`}>
      <div className="overflow-x-auto">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Shipment</th>
              <th className={thClass}>Arrival</th>
              <th className={thClass}>Status</th>
              <th className={`${thClass} ${numClass}`}>Units</th>
              <th className={`${thClass} ${numClass}`}>Landed per unit</th>
              <th className={`${thClass} ${numClass}`}>Change</th>
            </tr>
          </thead>
          <tbody>
            {item.history.map((h, n) => {
              const prev = item.history[n - 1]?.landedPerUnit;
              const change = prev && h.landedPerUnit ? Number(h.landedPerUnit) - Number(prev) : null;
              return (
                <tr key={h.shipmentId}>
                  <td className={tdClass}>
                    <Link className={linkClass} href={`/analytics/shipments/${h.shipmentId}/landed-cost`}>
                      {h.reference}
                    </Link>
                  </td>
                  <td className={tdClass}>{formatDate(h.expectedArrival)}</td>
                  <td className={tdClass}>
                    <CostingStatusMark status={h.costingStatus} />
                  </td>
                  <td className={`${tdClass} ${numClass}`}>
                    {formatQuantity(h.units)}
                    <div className="text-sm text-muted">{h.awaitingReceipt ? "shipped, awaiting receipt" : "usable"}</div>
                  </td>
                  <td className={`${tdClass} ${numClass} font-bold`}>
                    {h.landedPerUnit ? formatUnitCost(h.landedPerUnit) : <span className="text-red">Nothing usable</span>}
                  </td>
                  <td className={`${tdClass} ${numClass}`}>
                    {change === null ? (
                      <span className="text-muted">—</span>
                    ) : (
                      <>
                        {change >= 0 ? "+" : "−"}
                        {formatUnitCost(Math.abs(change).toFixed(4))}
                        <div className="text-sm text-muted">
                          {change >= 0 ? "+" : "−"}
                          {formatPercent(Math.abs(change).toFixed(4), prev!)}
                        </div>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-sm text-muted">Open a shipment to see what makes up its landed cost (UC-CA-14).</p>
    </Section>
  );
}

function ShareRow({ label, amount, total }: { label: string; amount: string; total: string }) {
  const share = Math.max(0, Math.min(100, (Number(amount) / Number(total)) * 100));
  return (
    <li className="flex flex-col gap-1">
      <div className="flex justify-between gap-4">
        <span className="font-bold">{label}</span>
        <span className="tabular-nums">
          {formatMoney(amount)} <span className="text-muted">· {formatPercent(amount, total)}</span>
        </span>
      </div>
      <div className="h-3 bg-paper" aria-hidden="true">
        <div className="h-full bg-ink" style={{ width: `${share}%` }} />
      </div>
    </li>
  );
}
