import { OrgScreen, DevicesView } from "@/features/organization";

export default function OrgDevicesScreen() {
  return (
    <OrgScreen eyebrow="Organization" title="Devices">
      <DevicesView />
    </OrgScreen>
  );
}
