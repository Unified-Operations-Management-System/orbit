import { DashboardPage, PageHeader } from "@/components/ui";
import { SimulationPlayground } from "@/features/production/components/simulation-playground";

// Factory simulation playground (vendored factory_core editor): founders
// design a schematic on the grid, verify it, and run the deterministic
// day-based simulation against the Go API's simulator endpoints.
export default function SimulationPage() {
  return (
    <DashboardPage fill header={<PageHeader eyebrow="Process" title="Simulation playground" />}>
      {/* Scrollable stage: the editor frame is h-full, so a taller-than-
          viewport inner area gives the grid/inspector more room while
          the page header stays put and the stage scrolls. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex h-[150dvh] min-h-[720px] flex-col">
          <SimulationPlayground />
        </div>
      </div>
    </DashboardPage>
  );
}
