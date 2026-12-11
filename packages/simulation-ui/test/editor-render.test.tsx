import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SimulationState, type SimulationBlock } from "@orbit/sim-view";
import {
  FactorySimulationEditor,
  RunDiagnosticsList,
} from "../src/simulation/factory-simulation-editor";
import { BlockInspector } from "../src/simulation/block-inspector";
import { ConnectionInspector } from "../src/simulation/connection-inspector";
import { SimulationModeControl } from "../src/simulation/simulation-mode-control";
import { TooltipProvider } from "../src/ui/tooltip";

const storage = {
  getItem: () => null,
  setItem: () => {},
};

const fetchFn = (async () =>
  new Response("{}", { status: 204 })) as typeof fetch;

const sourceBlock: SimulationBlock = {
  id: "source",
  column: 1,
  row: 1,
  config: {
    name: "Metal source",
    capacityPerMinute: 60,
    enabled: true,
    parts: [
      { type: "source", item: "raw", quantityPerCycle: 1, intervalTicks: 10 },
    ],
  },
};

const sinkBlock: SimulationBlock = {
  id: "sink",
  column: 2,
  row: 1,
  config: {
    name: "Product sink",
    capacityPerMinute: 60,
    enabled: true,
    parts: [{ type: "sink", item: "widget", quantityPerCycle: 1 }],
  },
};

describe("FactorySimulationEditor schedule surface", () => {
  it("renders the dedicated schedule tab in Edit mode", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <FactorySimulationEditor storage={storage} fetchFn={fetchFn} />
      </TooltipProvider>,
    );
    expect(html).toContain("Schedule");
    expect(html).toContain("Block palette");
    // The generic settings dialog no longer owns schedule fields.
    expect(html).not.toContain("Simulation schedule");
  });
});

describe("working-days editor copy", () => {
  it("explains invalid windows inline without pointing at Settings", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <BlockInspector
          block={sourceBlock}
          blockNumber={1}
          totalBlocks={1}
          connectedConnections={[]}
          editable
          moveMode={false}
          onClose={() => {}}
          onDelete={() => {}}
          onSelectBlock={() => {}}
          onSelectWire={() => {}}
          onMoveModeChange={() => {}}
          onCopy={() => {}}
          onSaveTemplate={() => {}}
          calendar={{
            blockId: "source",
            periodDays: 2,
            windows: [{ startDay: 0, endDay: 5 }],
          }}
          onCalendarChange={() => {}}
        />
      </TooltipProvider>,
    );
    expect(html).toContain("Working days are invalid");
    expect(html).toContain("Fix these values before saving or running");
    expect(html).not.toContain("fixed in Settings");
  });
});

describe("SimulationModeControl mid-flight safety", () => {
  it("disables every mode button while a run is in flight", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <SimulationModeControl
          state={SimulationState.Running}
          busy
          onStateChange={() => {}}
        />
      </TooltipProvider>,
    );
    expect(html).toContain('aria-disabled="true"');
    expect(html.match(/disabled=""/g)?.length).toBe(3);
  });
});

describe("connection endpoint editor", () => {
  it("renders from/to block selectors in Edit mode", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ConnectionInspector
          fromBlock={sourceBlock}
          toBlock={sinkBlock}
          blocks={[sourceBlock, sinkBlock]}
          delayTicks={2}
          editable
          onDelayChange={() => {}}
          onEndpointChange={() => null}
          onClose={() => {}}
          onDelete={() => {}}
          onReverse={() => {}}
          onSelectBlock={() => {}}
        />
      </TooltipProvider>,
    );
    expect(html).toContain("Connection source block");
    expect(html).toContain("Connection target block");
    expect(html).toContain("Metal source");
    expect(html).toContain("Product sink");
  });
});

describe("structured diagnostics list", () => {
  it("renders severity, path, block link, and legacy string entries", () => {
    const html = renderToStaticMarkup(
      <RunDiagnosticsList
        diagnostics={[
          {
            severity: "error",
            path: "/blocks/0/wires",
            message: "source has no outgoing connection",
            blockId: "source",
          },
          {
            severity: "warning",
            path: "schedule.orders[0]",
            message: "due day precedes release day",
          },
          { message: "verification failed" },
        ]}
        blocks={[sourceBlock, sinkBlock]}
        onSelectBlock={() => {}}
      />,
    );
    expect(html).toContain("error");
    expect(html).toContain("/blocks/0/wires");
    expect(html).toContain('title="Select block source"');
    expect(html).toContain("warning");
    expect(html).toContain("schedule.orders[0]");
    // Legacy strings keep rendering as plain list items without badges.
    expect(html).toContain("verification failed");
    expect(html).not.toContain('title="Select block sink"');
  });
});
