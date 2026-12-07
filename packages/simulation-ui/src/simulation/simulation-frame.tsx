import type { ReactNode } from "react";
import type { SimulationState } from "@orbit/sim-view";

export interface SimulationFrameProps {
  state: SimulationState;
  ariaBusy?: boolean;
  darkMode?: boolean;
  children?: ReactNode;
}

export function SimulationFrame({
  state,
  ariaBusy,
  darkMode = false,
  children,
}: SimulationFrameProps) {
  return (
    <div
      data-sim-state={state}
      data-theme={darkMode ? "dark" : "light"}
      aria-busy={ariaBusy}
      className="relative h-full min-h-[640px] w-full min-w-[920px] overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-50 shadow-sm"
    >
      {children}
    </div>
  );
}
