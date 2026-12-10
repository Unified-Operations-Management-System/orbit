import type { components } from "@orbit/api-client";
import { useQueryClient } from "@tanstack/react-query";

import { $api } from "@/lib/api";
import type { Role } from "@/lib/role";

// Organization and Access Management on the Go API: /members, /permissions,
// /auth/policy, /kiosk/devices, /audit. Types come from the OpenAPI contract.

export type Member = components["schemas"]["Member"];
export type MemberRole = components["schemas"]["MemberRole"];
export type MemberStatus = components["schemas"]["MemberStatus"];
export type FieldError = components["schemas"]["FieldError"];
export type AuthPolicy = components["schemas"]["AuthPolicy"];
export type AuthMethod = components["schemas"]["AuthMethod"];
export type SiteCheck = components["schemas"]["SiteCheck"];
export type KioskDevice = components["schemas"]["KioskDevice"];
export type KioskDeviceIssued = components["schemas"]["KioskDeviceIssued"];
export type AuditEntry = components["schemas"]["AuditEntry"];
export type AuditAction = components["schemas"]["AuditAction"];
export type PermissionRow = components["schemas"]["PermissionRow"];
export type PermissionAction = components["schemas"]["PermissionAction"];

/** Every role the API accepts, in display order (same order as the web app). */
export const memberRoles: MemberRole[] = ["Owner", "Supervisor", "Employee", "HR Admin"];

/** Maps the mobile sign-in roles onto the API's MemberRole enum. */
export const roleToMemberRole: Record<Role, MemberRole> = {
  owner: "Owner",
  supervisor: "Supervisor",
  employee: "Employee",
};

export const authMethods: AuthMethod[] = ["password", "badge_qr", "badge_nfc"];
export const siteChecks: SiteCheck[] = ["network", "location", "kiosk_device"];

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

/** Display names for the roles matrix rows; the matrix itself comes from the API. */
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

export const auditActionLabels: Record<AuditAction, string> = {
  "member.invited": "Member invited",
  "member.invite.resent": "Invitation resent",
  "member.invite.revoked": "Invitation revoked",
  "member.invite.accepted": "Invitation accepted",
  "member.approved": "Member approved",
  "member.deactivated": "Member deactivated",
  "role.changed": "Role changed",
  "permissions.updated": "Permissions updated",
  "auth.signed_in": "Signed in",
  "auth.sign_in_failed": "Sign-in failed",
  "auth.policy_updated": "Sign-in policy updated",
  "badge.issued": "Badge issued",
  "badge.revoked": "Badge revoked",
  "badge.locked": "Badge locked after wrong PINs",
  "badge.nfc_updated": "Badge NFC tag updated",
  "kiosk.device_registered": "Kiosk device registered",
  "kiosk.device_revoked": "Kiosk device revoked",
  "device.registered": "Device registered",
  "device.revoked": "Device revoked",
  "settings.updated": "Settings updated",
};

/**
 * A readable message from an API error: the field messages for 422, the detail
 * for 403/404/409, and "check your connection" when the request never reached
 * the server.
 */
export function problemMessage(err: unknown): string {
  if (err instanceof Error) return "Not saved. Check your connection and try again.";
  if (err && typeof err === "object") {
    const p = err as { detail?: string; errors?: { message: string }[] };
    if (p.errors?.length) return p.errors.map((e) => e.message.charAt(0).toUpperCase() + e.message.slice(1)).join(" ");
    if (p.detail) return p.detail.charAt(0).toUpperCase() + p.detail.slice(1) + ".";
  }
  return "Something went wrong. Try again.";
}

const ORG_PATHS = ["/members", "/permissions", "/auth/policy", "/kiosk/devices", "/audit"];

/** After any organization change, refetch every organization screen (and the audit trail). */
export function useRefreshOrg() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => ORG_PATHS.some((p) => JSON.stringify(q.queryKey).includes(p)) });
}

/** Members the caller may see (BR-OAM-R09): owner and HR admins see the whole company. */
export function useMembers() {
  return $api.useQuery("get", "/members");
}

/** The roles matrix; every member may read it, only the owner may edit. */
export function usePermissions() {
  return $api.useQuery("get", "/permissions");
}

/** The sign-in policy. Owner only. */
export function useAuthPolicy() {
  return $api.useQuery("get", "/auth/policy");
}

/** The organization's registered kiosk tablets. Owner only. */
export function useKioskDevices() {
  return $api.useQuery("get", "/kiosk/devices");
}

/** The audit history, newest first. Owner and HR administrators only. */
export function useAudit(limit = 500) {
  return $api.useQuery("get", "/audit", { params: { query: { limit } } });
}

export function useInviteMember() {
  const refresh = useRefreshOrg();
  return $api.useMutation("post", "/members", { onSuccess: refresh });
}

export function useApproveMember() {
  const refresh = useRefreshOrg();
  return $api.useMutation("post", "/members/{memberId}/approve", { onSuccess: refresh });
}

export function useDeactivateMember() {
  const refresh = useRefreshOrg();
  return $api.useMutation("post", "/members/{memberId}/deactivate", { onSuccess: refresh });
}

export function useChangeMemberRole() {
  const refresh = useRefreshOrg();
  return $api.useMutation("patch", "/members/{memberId}/role", { onSuccess: refresh });
}

export function useResendInvite() {
  const refresh = useRefreshOrg();
  return $api.useMutation("post", "/members/{memberId}/invite/resend", { onSuccess: refresh });
}

export function useRevokeInvite() {
  const refresh = useRefreshOrg();
  return $api.useMutation("delete", "/members/{memberId}/invite", { onSuccess: refresh });
}

export function useSavePermissions() {
  const refresh = useRefreshOrg();
  return $api.useMutation("put", "/permissions", { onSuccess: refresh });
}

export function useSaveAuthPolicy() {
  const refresh = useRefreshOrg();
  return $api.useMutation("put", "/auth/policy", { onSuccess: refresh });
}

export function useRegisterKioskDevice() {
  const refresh = useRefreshOrg();
  return $api.useMutation("post", "/kiosk/devices", { onSuccess: refresh });
}

export function useRevokeKioskDevice() {
  const refresh = useRefreshOrg();
  return $api.useMutation("delete", "/kiosk/devices/{id}", { onSuccess: refresh });
}

export const formatDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
export const formatDateTime = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
