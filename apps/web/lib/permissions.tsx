"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { MemberRole, PermissionAction, PermissionMatrix } from "@orbit/api-client";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole, type Role } from "@/lib/role";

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

type PermissionsState = { matrix: PermissionMatrix | null; isLoading: boolean; refresh: () => void };
const PermissionsContext = createContext<PermissionsState | null>(null);

// Cached for the signed-in role: the web app has no react-query, so a small
// context holds the one matrix every screen and the sidebar read. The fetched
// role travels with the data, so a role switch reads as loading instead of
// showing the previous role's matrix.
export function PermissionsProvider({ children }: { children: ReactNode }) {
  const { role } = useRole();
  const [fetched, setFetched] = useState<{ role: Role; matrix: PermissionMatrix | null } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/permissions", { headers: authHeaders(role) }).then(({ data }) => {
      if (!live) return;
      setFetched({ role, matrix: data ?? null });
    });
    return () => {
      live = false;
    };
  }, [role, version]);

  const isLoading = role !== null && fetched?.role !== role;
  const matrix = fetched?.role === role ? fetched.matrix : null;
  const refresh = () => setVersion((v) => v + 1);
  return <PermissionsContext value={{ matrix, isLoading, refresh }}>{children}</PermissionsContext>;
}

export function usePermissions(): PermissionsState {
  const ctx = useContext(PermissionsContext);
  if (!ctx) throw new Error("usePermissions must be used inside PermissionsProvider");
  return ctx;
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
