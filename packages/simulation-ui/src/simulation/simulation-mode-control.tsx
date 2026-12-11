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
  /**
   * A verify/run request is in flight: mode buttons are disabled so
   * results cannot land on the view the user just switched to (U7/R19).
   */
  busy?: boolean;
  onStateChange(state: SimulationState): void;
}

export interface RunFeedback {
  status: "submitting" | "completed" | "error" | "cancelled";
  message: string;
  /** Secondary line, e.g. the 413 budget guidance. */
  guidance?: string;
  /** Full untruncated simulator text (500 responses). */
  details?: string;
  /** Structured verification diagnostics (422 responses, U8 shapes). */
  errors?: Array<{
    message: string;
    severity?: "error" | "warning" | "info";
    path?: string;
    blockId?: string;
  }>;
}

export function SimulationModeControl({
  state,
  toolbar,
  busy = false,
  onStateChange,
}: SimulationModeControlProps) {
  return (
    <div className="pointer-events-none absolute left-1/2 top-3 z-30 flex w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 flex-col items-center gap-2">
      <div className="pointer-events-auto flex min-h-12 w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white/95 px-2 py-1 shadow-md">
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
                    aria-disabled={busy || undefined}
                    disabled={busy}
                    onClick={() => onStateChange(mode)}
                    className={`flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50 ${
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
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 overflow-x-auto max-sm:w-full max-sm:justify-start">
          {toolbar}
        </div>
      </div>
    </div>
  );
}
