import { PageHeader } from "@/components/ui";
import { SimulationEditor } from "@/features/production";

export default function ProductionPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Functional area"
        title="Process"
      />
      <SimulationEditor />
    </main>
  );
}
