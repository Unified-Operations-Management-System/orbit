"use client";

export {
  FactorySimulationEditor,
  type FactorySimulationEditorProps,
} from "./simulation/factory-simulation-editor";
export {
  BlockInspector,
  type BlockInspectorProps,
  type InspectedConnection,
} from "./simulation/block-inspector";
export {
  ConnectionInspector,
  type ConnectionInspectorProps,
} from "./simulation/connection-inspector";
export {
  SimulationFrame,
  type SimulationFrameProps,
} from "./simulation/simulation-frame";
export {
  SimulationGrid,
  type SimulationGridProps,
} from "./simulation/simulation-grid";
export {
  SimulationModeControl,
  type SimulationModeControlProps,
  type RunFeedback,
} from "./simulation/simulation-mode-control";
export {
  SimulationRunBar,
  type SimulationRunBarProps,
} from "./simulation/simulation-run-bar";
export { PartEditor, type PartEditorProps } from "./simulation/part-editor";
export {
  ResultsStrip,
  type ResultsStripProps,
} from "./simulation/results-strip";
export {
  ResultsBoard,
  type ResultsBoardProps,
} from "./simulation/orders-board";
// StacksChart is intentionally NOT re-exported here: the run bar
// lazy-loads it (React.lazy) when its dialog opens, and a static root
// re-export would pull the chart chunk into every consumer's initial
// bundle, defeating that boundary. Its props type stays available.
export type { StacksChartProps } from "./simulation/stacks-chart";
export type {
  TooltipContentProps,
  TooltipProviderProps,
} from "./ui/tooltip";
export {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./ui/tooltip";
