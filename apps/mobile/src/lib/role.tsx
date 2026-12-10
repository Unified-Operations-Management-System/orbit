import type { MemberRole } from "@orbit/api-client";
import { createContext, useContext, useState, type ReactNode } from "react";

import { api, setAuthToken } from "@/lib/api";
import { queryClient } from "@/lib/query-client";

// Sign-in state. A real session (work email + password → POST /auth/sign-in) keeps its
// token in memory only, so closing the app signs the member out. In development the demo
// role buttons still hand out dev:<role> tokens the API maps to a seeded member.
export type Role = "owner" | "supervisor" | "employee" | "hr-admin";
export const roleLabels: Record<Role, string> = {
  owner: "Owner",
  supervisor: "Supervisor",
  employee: "Employee",
  "hr-admin": "HR Admin",
};

// The app role for a signed-in member. Hiding things by role is UX only; the API enforces permissions.
export const roleFor = (r: MemberRole): Role =>
  r === "Owner" ? "owner" : r === "Supervisor" ? "supervisor" : r === "HR Admin" ? "hr-admin" : "employee";

type RoleState = {
  role: Role | null;
  /** Demo sign-in for development: a dev:<role> token, no password. */
  signIn: (r: Role) => void;
  /** Real sign-in: the session token from POST /auth/sign-in plus the member's role. */
  signInWithToken: (token: string, r: Role) => void;
  signOut: () => void;
};
const RoleContext = createContext<RoleState | null>(null);

export function RoleProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<Role | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const start = (t: string, r: Role) => {
    setAuthToken(t);
    setToken(t);
    queryClient.clear(); // never show the previous member's data
    setRole(r);
  };
  const signIn = (r: Role) => start(`dev:${r}`, r);
  const signInWithToken = (t: string, r: Role) => start(t, r);
  const signOut = () => {
    if (token && !token.startsWith("dev:")) {
      // Ending the session on the server is a courtesy: an unknown or already ended
      // session is a no-op, so a failed call never blocks signing out on the device.
      void api.POST("/auth/sign-out", { headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
    }
    setAuthToken(null);
    setToken(null);
    queryClient.clear();
    setRole(null);
  };
  return <RoleContext value={{ role, signIn, signInWithToken, signOut }}>{children}</RoleContext>;
}

export function useRole(): RoleState {
  const ctx = useContext(RoleContext);
  if (!ctx) throw new Error("useRole must be used inside RoleProvider");
  return ctx;
}
