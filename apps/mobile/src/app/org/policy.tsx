import { OrgScreen, PolicyView } from "@/features/organization";

export default function OrgPolicyScreen() {
  return (
    <OrgScreen eyebrow="Organization" title="Sign-in policy">
      <PolicyView />
    </OrgScreen>
  );
}
