"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { OrbitMark } from "@/components/orbit-mark";
import { Alert, Button, Input, Shape } from "@/components/ui";
import { colors, type AreaShape } from "@orbit/design-tokens";
import { browserApi } from "@/lib/api/browser";
import { roleFor, roleLabels, useRole, type Role } from "@/lib/role";

// The API answers every rejection with the same 401, so the message never says
// which factor failed or whether the email belongs to a member.
const SIGN_IN_FAILED = "Email or password is incorrect";

// The demo list starts hidden, so the real sign-in is what shows after every reload.
// Testers tap "Show demo roles", remembered in this browser until they hide it again.
// Development only; it never affects what the API allows.
const DEMO_KEY = "orbit.demo-roles";
const demoListeners = new Set<() => void>();
const subscribeDemo = (cb: () => void) => {
  demoListeners.add(cb);
  return () => demoListeners.delete(cb);
};
const readShowDemo = () => {
  try {
    return localStorage.getItem(DEMO_KEY) === "shown";
  } catch {
    return false;
  }
};
const setShowDemo = (show: boolean) => {
  try {
    if (show) localStorage.setItem(DEMO_KEY, "shown");
    else localStorage.removeItem(DEMO_KEY);
  } catch {
    // Storage can be unavailable (private mode); the list is just hidden again next time.
  }
  demoListeners.forEach((l) => l());
};

const demoChoices: { role: Role; blurb: string; shape: AreaShape; color: string }[] = [
  { role: "owner", blurb: "Company setup, members, costs and every area", shape: "circle", color: colors.red },
  { role: "supervisor", blurb: "Team, schedules, production and stock", shape: "square", color: colors.blue },
  { role: "employee", blurb: "My shift, clock in and my tasks", shape: "triangle", color: colors.yellow },
  { role: "hr-admin", blurb: "People, time off and timecards", shape: "quarter", color: colors.muted },
];

export default function SignInPage() {
  const { signIn, signInWithToken } = useRole();
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Development only: the demo list can be hidden on screen, e.g. to present the real sign-in.
  const showDemo = useSyncExternalStore(subscribeDemo, readShowDemo, () => false);

  const passwordSignIn = async () => {
    setBusy(true);
    setError(undefined);
    const { data, error } = await browserApi.POST("/auth/sign-in", {
      body: { method: "password", email, password },
    });
    setBusy(false);
    if (error) return setError(SIGN_IN_FAILED);
    signInWithToken(data.token, roleFor(data.member.role));
    router.push("/");
  };

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
      <div className="flex items-center gap-3">
        <OrbitMark size={36} />
        <span className="text-2xl font-extrabold">orbit</span>
      </div>
      <div>
        <h1 className="text-[32px] font-extrabold leading-[1.05]">Sign in</h1>
        <p className="mt-2 text-muted">With the work email and password your company gave you.</p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void passwordSignIn();
        }}
      >
        {error ? <Alert tone="error" title={error} /> : null}
        <Input label="Work email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <Input
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <div className="mt-2">
          <Button type="submit" disabled={busy}>
            Sign in
          </Button>
        </div>
      </form>
      {process.env.NODE_ENV !== "production" && !showDemo ? (
        <button type="button" onClick={() => setShowDemo(true)} className="self-start text-sm underline">
          Show demo roles
        </button>
      ) : null}
      {process.env.NODE_ENV !== "production" && showDemo ? (
        <section aria-label="Demo roles">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-[0.12em] text-muted">Demo roles</h2>
            <button type="button" onClick={() => setShowDemo(false)} className="text-sm underline">
              Hide demo roles
            </button>
          </div>
          <p className="mb-2 mt-1 text-sm text-muted">Skip the password and look around as a seeded member.</p>
          <ul className="flex flex-col border-t-2 border-ink">
            {demoChoices.map((c) => (
              <li key={c.role} className="border-b border-line">
                <button
                  type="button"
                  onClick={() => {
                    signIn(c.role);
                    router.push("/");
                  }}
                  className="flex w-full items-center gap-4 py-5 text-left hover:bg-surface"
                >
                  <Shape shape={c.shape} color={c.color} size={24} />
                  <span className="flex flex-col">
                    <span className="text-lg font-bold">{roleLabels[c.role]}</span>
                    <span className="text-sm text-muted">{c.blurb}</span>
                  </span>
                  <span aria-hidden className="ml-auto text-xl">
                    →
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
