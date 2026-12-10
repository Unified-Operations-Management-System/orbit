import type { MemberRole, PermissionAction, PermissionMatrix } from "@orbit/api-client";

import { $api } from "@/lib/api";
import { useRole, type Role } from "@/lib/role";

// The editable roles matrix (GET /permissions) decides who may do what. Hiding
// UI the matrix denies is UX only; the API enforces the same rows.
export type { PermissionAction };

/** App sign-in role -> API MemberRole. String keys so a new sign-in role can't break it. */
export const roleToMemberRole: Record<string, MemberRole> = {
  owner: "Owner",
  supervisor: "Supervisor",
  employee: "Employee",
  "hr-admin": "HR Admin",
};

/** The roles matrix, cached by react-query like every other API read. */
export function usePermissions(): { matrix: PermissionMatrix | null; isLoading: boolean } {
  const query = $api.useQuery("get", "/permissions");
  return { matrix: query.data ?? null, isLoading: query.isPending };
}

/** Pure check, for places that already hold the matrix (e.g. "is this nav section empty?"). */
export function canPerform(matrix: PermissionMatrix | null, role: Role | null, action?: PermissionAction): boolean {
  if (!action) return true;
  if (!matrix || !role) return false;
  const memberRole = roleToMemberRole[role];
  return memberRole ? (matrix.rows.find((r) => r.action === action)?.allowed.includes(memberRole) ?? false) : false;
}

/** Whether the signed-in role may perform `action`; false while loading or without a role. */
export function useCan(action?: PermissionAction): boolean {
  const { role } = useRole();
  const { matrix, isLoading } = usePermissions();
  if (!action) return true;
  if (isLoading) return false;
  return canPerform(matrix, role, action);
}
