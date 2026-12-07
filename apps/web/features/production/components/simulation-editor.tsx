"use client";

import {
  FactorySimulationEditor,
  TooltipProvider,
} from "@orbit/simulation-ui";

export function SimulationEditor() {
  return (
    <TooltipProvider>
      <div className="min-h-[720px] min-w-0 overflow-x-auto">
        <FactorySimulationEditor
          runEndpoint="/api/v1/runs"
          verifyEndpoint="/api/v1/verify"
        />
      </div>
    </TooltipProvider>
  );
}
