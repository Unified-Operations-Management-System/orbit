import type { AuditAction } from "@orbit/api-client";

export type { AuditAction, AuditEntry } from "@orbit/api-client";

export const actionLabels: Record<AuditAction, string> = {
  "member.invited": "Member invited",
  "member.invite.resent": "Invitation re-sent",
  "member.invite.revoked": "Invitation revoked",
  "member.invite.accepted": "Invitation accepted",
  "member.approved": "Member approved",
  "member.deactivated": "Member deactivated",
  "role.changed": "Role changed",
  "device.registered": "Device registered",
  "device.revoked": "Device revoked",
  "settings.updated": "Settings updated",
  "permissions.updated": "Permissions updated",
  "auth.signed_in": "Signed in",
  "auth.sign_in_failed": "Sign-in failed",
  "auth.policy_updated": "Sign-in policy updated",
  "badge.issued": "Badge issued",
  "badge.locked": "Badge locked",
  "badge.revoked": "Badge revoked",
  "badge.nfc_updated": "Badge NFC tag updated",
  "kiosk.device_registered": "Kiosk device registered",
  "kiosk.device_revoked": "Kiosk device revoked",
};
