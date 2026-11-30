import { OrgScreen, AuditView } from "@/features/organization";

export default function OrgAuditScreen() {
  return (
    <OrgScreen eyebrow="Organization" title="Audit history">
      <AuditView />
    </OrgScreen>
  );
}
