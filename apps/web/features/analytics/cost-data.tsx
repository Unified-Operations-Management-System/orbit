"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Alert } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole, type Role } from "@/lib/role";
import { problemMessage, type ExchangeRate, type Item, type PurchaseOrder, type Shipment, type Supplier } from "./api";
import { PageSkeleton } from "./components/ui";

// Loads the Cost Analytics data from the Go API for the signed-in role and hands it to every
// screen in the area. The role lives in the browser (lib/role.tsx), so the calls are made from
// here rather than from Server Components; the API checks costs.view on every request.

type Data = {
  suppliers: Supplier[];
  items: Item[];
  rates: ExchangeRate[];
  purchaseOrders: PurchaseOrder[];
  shipments: Shipment[];
};

export type CostData = Data & {
  role: Role;
  getPurchaseOrder: (id: string) => PurchaseOrder | undefined;
  getShipment: (id: string) => Shipment | undefined;
  getShipmentsForPurchaseOrder: (purchaseOrderId: string) => Shipment[];
  /** Swap in a shipment the API just returned after a change. */
  replaceShipment: (s: Shipment) => void;
  /** Reload everything, e.g. after a purchase order or supplier is added. */
  reload: () => void;
};

const Ctx = createContext<CostData | null>(null);

async function load(role: Role): Promise<{ data?: Data; error?: string; forbidden?: boolean }> {
  const headers = authHeaders(role);
  const [suppliers, items, rates, purchaseOrders, shipments] = await Promise.all([
    browserApi.GET("/cost/suppliers", { headers }),
    browserApi.GET("/cost/items", { headers }),
    browserApi.GET("/cost/exchange-rates", { headers }),
    browserApi.GET("/cost/purchase-orders", { headers }),
    browserApi.GET("/cost/shipments", { headers }),
  ]);
  const failed = [suppliers, items, rates, purchaseOrders, shipments].find((r) => r.error);
  if (failed) return { error: problemMessage(failed.error), forbidden: failed.response.status === 403 };
  return {
    data: {
      suppliers: suppliers.data ?? [],
      items: items.data ?? [],
      rates: rates.data ?? [],
      purchaseOrders: purchaseOrders.data ?? [],
      shipments: shipments.data ?? [],
    },
  };
}

export function CostDataProvider({ children }: { children: ReactNode }) {
  const { role, ready } = useRole();
  const [data, setData] = useState<Data>();
  const [failure, setFailure] = useState<{ message: string; forbidden: boolean }>();

  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  // Results are applied in the promise callback, and dropped if the role changed meanwhile.
  useEffect(() => {
    if (!role) return;
    let live = true;
    load(role).then(
      (r) => {
        if (!live) return;
        if (r.data) {
          setData(r.data);
          setFailure(undefined);
        } else {
          setFailure({ message: r.error ?? "Something went wrong.", forbidden: !!r.forbidden });
        }
      },
      () => live && setFailure({ message: "The Orbit API isn't reachable. Is it running on port 8080?", forbidden: false }),
    );
    return () => {
      live = false;
    };
  }, [role, version]);

  if (ready && !role) return <Alert tone="info" title="Sign in to see cost analytics." />;
  if (failure && !data)
    return failure.forbidden ? (
      <Alert tone="warning" title="Your role can't see costs.">
        <span className="text-sm">The owner grants this under Organization → Roles and permissions (“View costs”).</span>
      </Alert>
    ) : (
      <Alert tone="error" title="Couldn't load cost data">
        <span className="text-sm">{failure.message}</span>
      </Alert>
    );
  if (!data || !role) return <PageSkeleton />;

  const value: CostData = {
    ...data,
    role,
    getPurchaseOrder: (id) => data.purchaseOrders.find((po) => po.id === id),
    getShipment: (id) => data.shipments.find((s) => s.id === id),
    getShipmentsForPurchaseOrder: (id) => data.shipments.filter((s) => s.purchaseOrderId === id),
    replaceShipment: (s) => setData({ ...data, shipments: data.shipments.map((x) => (x.id === s.id ? s : x)) }),
    reload,
  };
  return <Ctx value={value}>{children}</Ctx>;
}

export function useCost(): CostData {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useCost must be used inside CostDataProvider");
  return ctx;
}

/** Wraps a screen so it loads the Cost data for the signed-in role before rendering. */
export function withCostData<P extends object>(Screen: (props: P) => ReactNode) {
  function WithCostData(props: P) {
    return (
      <CostDataProvider>
        <Screen {...props} />
      </CostDataProvider>
    );
  }
  WithCostData.displayName = `WithCostData(${Screen.name})`;
  return WithCostData;
}
