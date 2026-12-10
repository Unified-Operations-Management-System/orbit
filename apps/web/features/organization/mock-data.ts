import type { components, MemberRole, PermissionAction } from "@orbit/api-client";

export type { Member, MemberRole } from "@orbit/api-client";

type AuthMethod = components["schemas"]["AuthMethod"];
type SiteCheck = components["schemas"]["SiteCheck"];

export const memberRoles: MemberRole[] = ["Owner", "Supervisor", "Employee", "HR Admin"];

// Display names for the sign-in methods and the checks on where sign-in happens;
// the policy itself comes from the API (Owner only).
export const methodLabels: Record<AuthMethod, string> = {
  password: "Password",
  badge_qr: "Badge QR",
  badge_nfc: "Badge NFC",
};

export const siteCheckLabels: Record<SiteCheck, string> = {
  network: "Plant Wi-Fi",
  location: "On site (GPS)",
  kiosk_device: "Registered tablet",
};

// Display names for the roles matrix rows; the matrix itself comes from the API.
export const permissionLabels: Record<PermissionAction, string> = {
  "company.edit": "Edit company profile and settings",
  "members.manage": "Invite, approve and deactivate members",
  "roles.assign": "Assign roles",
  "schedules.publish": "Build and publish schedules",
  "timecards.approve": "Approve time cards",
  "costs.view": "View costs and margins",
  "goods.receive": "Receive goods at the dock",
  "shift.clock": "Clock in and view own shift",
};
