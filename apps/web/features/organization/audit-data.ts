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
  "cost.purchase_order_recorded": "Purchase order recorded",
  "cost.landed_cost_finalised": "Landed cost finalised",
  "cost.receipt_recorded": "Goods receipt recorded",
  "hr.schedule_published": "Schedule published",
  "hr.timecard_corrected": "Timecard corrected",
  "hr.correction_reviewed": "Time correction reviewed",
  "hr.time_off_reviewed": "Time-off request reviewed",
  "process.design_saved": "Process design saved",
  "process.design_published": "Process design published",
  "sim.run_started": "Simulation run started",
  "sim.run_failed": "Simulation run failed",
  "task.assigned": "Task assigned",
  "task.completed": "Task completed",
};

/** Every recorded action, grouped by the area that produces it (filter order). */
export const actionGroups: { area: string; actions: AuditAction[] }[] = [
  {
    area: "Members",
    actions: ["member.invited", "member.approved", "member.deactivated", "role.changed", "permissions.updated"],
  },
  {
    area: "Sign-in and devices",
    actions: [
      "auth.signed_in",
      "auth.sign_in_failed",
      "auth.policy_updated",
      "badge.issued",
      "badge.revoked",
      "badge.nfc_updated",
      "kiosk.device_registered",
      "kiosk.device_revoked",
      "device.registered",
      "device.revoked",
      "settings.updated",
    ],
  },
  {
    area: "Cost",
    actions: ["cost.purchase_order_recorded", "cost.landed_cost_finalised", "cost.receipt_recorded"],
  },
  {
    area: "HR",
    actions: ["hr.schedule_published", "hr.timecard_corrected", "hr.correction_reviewed", "hr.time_off_reviewed"],
  },
  {
    area: "Process and simulation",
    actions: [
      "process.design_saved",
      "process.design_published",
      "sim.run_started",
      "sim.run_failed",
      "task.assigned",
      "task.completed",
    ],
  },
];

/** Flat filter options, with the area as a label prefix since Select has no groups. */
export const actionOptions = actionGroups.flatMap((g) =>
  g.actions.map((value) => ({ value, label: `${g.area} — ${actionLabels[value]}` })),
);
