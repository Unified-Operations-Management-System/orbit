import { OrgScreen, MembersView } from "@/features/organization";

export default function OrgMembersScreen() {
  return (
    <OrgScreen eyebrow="Organization" title="Members">
      <MembersView />
    </OrgScreen>
  );
}
