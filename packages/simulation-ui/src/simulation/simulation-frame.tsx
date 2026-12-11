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
      className="relative h-full min-h-[480px] w-full touch-pan-y overflow-hidden rounded-2xl border border-[var(--sim-panel-border)] bg-[var(--sim-app-bg)] text-[var(--sim-text-primary)] shadow-sm lg:min-h-[640px]"
    >
      {children}
    </div>
  );
}
