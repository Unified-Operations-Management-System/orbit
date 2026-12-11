import { DashboardPage, PageHeader } from "@/components/ui";
import { SimulationPlayground } from "@/features/production/components/simulation-playground";

// Factory simulation playground (vendored factory_core editor): founders
// design a schematic on the grid, verify it, and run the deterministic
// day-based simulation against the Go API's simulator endpoints.
export default function SimulationPage() {
  return (
    <DashboardPage fill header={<PageHeader eyebrow="Process" title="Simulation playground" />}>
      <div className="flex min-h-0 flex-1 flex-col">
        <SimulationPlayground />
      </div>
    </DashboardPage>
  );
}
