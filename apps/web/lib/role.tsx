"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { MemberRole } from "@orbit/api-client";
import { browserApi } from "@/lib/api/browser";

// Sign-in state. A real session (email + password → POST /auth/sign-in) stores
// its opaque token; the API accepts it for every call. In development the role
// switcher on the sign-in screen still hands out dev:<role> tokens the API maps
// to a seeded member, so the demo keeps working without an account.
export type Role = "owner" | "supervisor" | "employee" | "hr-admin";
export const roleLabels: Record<Role, string> = {
  owner: "Owner",
  supervisor: "Supervisor",
  employee: "Employee",
  "hr-admin": "HR Admin",
};

// The role of a signed-in member, for the sidebar and role-gated UI. Hiding
// things by role is UX only; the API enforces permissions.
export const roleFor = (r: MemberRole): Role =>
  r === "Owner" ? "owner" : r === "Supervisor" ? "supervisor" : r === "HR Admin" ? "hr-admin" : "employee";

const ROLE_KEY = "orbit.role";
const TOKEN_KEY = "orbit.session-token";
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const emit = () => listeners.forEach((l) => l());
const readRole = (): Role | null => {
  const v = localStorage.getItem(ROLE_KEY);
  return v === "owner" || v === "supervisor" || v === "employee" || v === "hr-admin" ? v : null;
};

type RoleState = {
  role: Role | null;
  ready: boolean;
  /** Dev demo sign-in: a dev:<role> token, no password. */
  signIn: (r: Role) => void;
  /** Real sign-in: the session token from POST /auth/sign-in plus the member's role. */
  signInWithToken: (token: string, r: Role) => void;
  signOut: () => void;
};
const RoleContext = createContext<RoleState | null>(null);

// localStorage is read through useSyncExternalStore: null on the server, real value after hydration.
export function RoleProvider({ children }: { children: ReactNode }) {
  const role = useSyncExternalStore(subscribe, readRole, () => null);
  const ready = useSyncExternalStore(subscribe, () => true, () => false);

  const signIn = (r: Role) => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(ROLE_KEY, r);
    emit();
  };
  const signInWithToken = (token: string, r: Role) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(ROLE_KEY, r);
    emit();
  };
  const signOut = () => {
    const token = readToken();
    if (token) {
      // Revoking the session server-side is a courtesy: an absent, unknown or
      // already ended session is a no-op, so this never blocks local sign-out.
      void browserApi.POST("/auth/sign-out", { headers: { Authorization: `Bearer ${token}` } });
    }
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ROLE_KEY);
    emit();
  };

  return <RoleContext value={{ role, ready, signIn, signInWithToken, signOut }}>{children}</RoleContext>;
}

const readToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null; // server render, or storage unavailable
  }
};

/**
 * Authorization header for the signed-in member: the session token when there is
 * one. The dev:<role> fallback exists only so the non-production demo sign-in
 * works; production builds never mint one (the API rejects dev tokens in prod
 * anyway, and an empty Bearer is ignored).
 */
export const authHeaders = (role: Role) => {
  const token = readToken() ?? (process.env.NODE_ENV === "production" ? "" : `dev:${role}`);
  return { Authorization: token ? `Bearer ${token}` : "" };
};

export function useRole(): RoleState {
  const ctx = useContext(RoleContext);
  if (!ctx) throw new Error("useRole must be used inside RoleProvider");
  return ctx;
}
