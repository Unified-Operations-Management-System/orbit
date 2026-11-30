import { OrgScreen, RolesView } from "@/features/organization";

export default function OrgRolesScreen() {
  return (
    <OrgScreen eyebrow="Organization" title="Roles and permissions">
      <RolesView />
    </OrgScreen>
  );
}
