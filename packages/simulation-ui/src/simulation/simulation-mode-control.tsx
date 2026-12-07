import type { ReactNode } from "react";
import { Eye, Pencil, Play } from "lucide-react";
import { SimulationState } from "@orbit/sim-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

const MODES = [
  {
    state: SimulationState.Edit,
    label: "Edit",
    description: "Place and configure blocks, and connect them.",
    Icon: Pencil,
  },
  {
    state: SimulationState.Viewing,
    label: "View",
    description: "Inspect the simulation without editing.",
    Icon: Eye,
  },
  {
    state: SimulationState.Running,
    label: "Run",
    description: "Run the simulation.",
    Icon: Play,
  },
];

export interface SimulationModeControlProps {
  state: SimulationState;
  toolbar?: ReactNode;
  onStateChange(state: SimulationState): void;
}

export interface RunFeedback {
  status: "submitting" | "completed" | "error";
  message: string;
}

export function SimulationModeControl({
  state,
  toolbar,
  onStateChange,
}: SimulationModeControlProps) {
  return (
    <div className="pointer-events-none absolute left-1/2 top-3 z-30 flex w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 flex-col items-center gap-2">
      <div className="pointer-events-auto flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white/95 px-2 py-1 shadow-md">
        <div
          aria-label="Simulation mode"
          role="group"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-neutral-200 bg-neutral-50 p-1"
        >
          {MODES.map(({ state: mode, label, description, Icon }) => {
            const selected = mode === state;

            return (
              <Tooltip key={mode}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onStateChange(mode)}
                    className={`flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                      selected
                        ? "bg-indigo-600 text-white"
                        : "text-neutral-600 hover:bg-neutral-100"
                    }`}
                  >
                    <Icon aria-hidden="true" size={16} />
                    <span>{label}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p className="font-medium">{label} mode</p>
                  <p className="text-neutral-300">{description}</p>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 overflow-x-auto">
          {toolbar}
        </div>
      </div>
    </div>
  );
}
