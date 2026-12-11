import type { SimulationEvent } from "@orbit/sim-view";

export type EventTone = "neutral" | "info" | "good" | "warn" | "bad";

export interface FormattedEvent {
  title: string;
  summary: string;
  tone: EventTone;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : "0";
}

export function formatEvent(event: SimulationEvent): FormattedEvent {
  switch (event.type) {
    case "order_released": {
      const { order, product, quantity } = event.payload;
      return {
        title: "Order released",
        summary: `${order}: ${quantity} × ${product}`,
        tone: "info",
      };
    }
    case "order_completed": {
      const { order, quantity, late } = event.payload;
      return {
        title: late ? "Order completed late" : "Order completed",
        summary: `${order}: ${plural(quantity, "unit")} delivered`,
        tone: late ? "warn" : "good",
      };
    }
    case "order_cancelled":
      return {
        title: "Order cancelled",
        summary: event.payload.order,
        tone: "bad",
      };
    case "job_created": {
      const { job, order, quantity } = event.payload;
      return {
        title: "Job created",
        summary: `${job} for ${order} (${plural(quantity, "unit")})`,
        tone: "info",
      };
    }
    case "job_moved": {
      const { job, from, to } = event.payload;
      return {
        title: "Job moved",
        summary: `${job}: ${from} → ${to}`,
        tone: "neutral",
      };
    }
    case "step_started": {
      const { job, step, resource } = event.payload;
      return {
        title: "Step started",
        summary: `${job} · ${step} on ${resource}`,
        tone: "info",
      };
    }
    case "step_finished": {
      const { job, step, resource, good, scrap } = event.payload;
      return {
        title: "Step finished",
        summary: `${job} · ${step} on ${resource} — ${good} good, ${scrap} scrap`,
        tone: scrap > 0 ? "warn" : "good",
      };
    }
    case "step_interrupted": {
      const { id, step, resource } = event.payload;
      return {
        title: "Step interrupted",
        summary: `${id} · ${step} on ${resource}`,
        tone: "warn",
      };
    }
    case "resource_failed":
      return {
        title: "Resource failed",
        summary: event.payload.resource,
        tone: "bad",
      };
    case "resource_repaired":
      return {
        title: "Resource repaired",
        summary: event.payload.resource,
        tone: "good",
      };
    case "resource_shift":
      return {
        title: event.payload.on_shift ? "Shift started" : "Shift ended",
        summary: event.payload.resource,
        tone: "neutral",
      };
    case "stock_changed": {
      const { buffer, item, delta, level } = event.payload;
      return {
        title: "Stock changed",
        summary: `${buffer}: ${item} ${signed(delta)} → level ${level}`,
        tone: "neutral",
      };
    }
    case "stock_out": {
      const { buffer, item, shortfall } = event.payload;
      return {
        title: "Stock out",
        summary: `${buffer}: short ${shortfall} × ${item}`,
        tone: "bad",
      };
    }
    case "day_snapshot": {
      const { buffers, resources, jobs } = event.payload;
      return {
        title: "Day snapshot",
        summary: `Day ${event.time} snapshot — ${plural(buffers.length, "buffer")}, ${plural(resources.length, "resource")}, ${plural(jobs.length, "job")}`,
        tone: "neutral",
      };
    }
    case "run_summary": {
      const { kpis, meta } = event.payload;
      return {
        title: "Run summary",
        summary: `${plural(kpis.ordersCompleted, "order")} completed, ${plural(kpis.ordersLate, "late order")} · ${plural(meta.eventsProcessed, "event")} processed (days ${kpis.windowStart}–${kpis.windowEnd})`,
        tone: "good",
      };
    }
  }
}

export const EVENT_TONE_CLASSES: Record<EventTone, string> = {
  neutral: "border-l-neutral-300",
  info: "border-l-indigo-400",
  good: "border-l-emerald-500",
  warn: "border-l-amber-500",
  bad: "border-l-red-500",
};
