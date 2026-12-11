import { DashboardPage, EmptyState, PageHeader } from "@/components/ui";

// Placeholder: the Process champion replaces the empty state with their screens.
export default function ProductionPage() {
  return (
    <DashboardPage header={<PageHeader eyebrow="Functional area" title="Process" />}>
      <EmptyState area="production" title="Screens in progress" body="Workflow builder and process view for this area land here during Iteration 4. The simulation playground lives under the Simulation tab." />
    </DashboardPage>
  );
}
