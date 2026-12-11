import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createSimulationModel, SimulationState } from "@orbit/sim-view";
import { FactorySimulationEditor } from "../src/simulation/factory-simulation-editor";
import { SimulationGrid } from "../src/simulation/simulation-grid";
import { TooltipProvider } from "../src/ui/tooltip";

const storage = {
  getItem: () => null,
  setItem: () => {},
};

const fetchFn = (async () =>
  new Response("{}", { status: 204 })) as typeof fetch;

const noop = () => {};

describe("grid keyboard region", () => {
  it("exposes the grid as a focusable application region", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <SimulationGrid
          model={createSimulationModel()}
          state={SimulationState.Edit}
          playbackEvents={[]}
          playbackTime={0}
          pendingSourceId={null}
          movingBlockId={null}
          activeBlockId={null}
          activeWireId={null}
          onToggleFullscreen={noop}
          onPlace={noop}
          onMoveBlock={noop}
          onWireBlock={noop}
          onDragConnect={noop}
          onDeleteBlock={noop}
          onSelectBlock={noop}
          onSelectWire={noop}
          onHoverBlock={noop}
          onCancelWire={noop}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('role="application"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("Simulation grid. Arrow keys");
    expect(html).toContain("touch-pan-y");
  });
});

describe("shortcuts help", () => {
  it("ships the documented shortcut map in the editor", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <FactorySimulationEditor storage={storage} fetchFn={fetchFn} />
      </TooltipProvider>,
    );

    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("Start a connection from the focused block");
    expect(html).toContain("Jump to the first or last day");
    expect(html).toContain("In move mode, nudge the block one cell");
  });
});
