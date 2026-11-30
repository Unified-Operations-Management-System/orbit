"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { colors } from "@orbit/design-tokens";
import type { components, Problem } from "@orbit/api-client";

type InviteInfo = components["schemas"]["InviteInfo"];
import { OrbitMark } from "@/components/orbit-mark";
import { Alert, Button, Card, Input, Shape } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";

const problemMessage = (p: Problem | undefined) => p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";

// The invitation link is public and one-time: it shows what the person needs to
// decide (company, email, role), then swaps the token for a name and password.
// The member stays Pending until the owner approves them.
export function AcceptInviteView({ token }: { token: string }) {
  const [info, setInfo] = useState<InviteInfo>();
  const [loadError, setLoadError] = useState<string>();
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [nameError, setNameError] = useState<string>();
  const [passwordError, setPasswordError] = useState<string>();
  const [confirmError, setConfirmError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    let live = true;
    void browserApi.GET("/invites/{token}", { params: { path: { token } } }).then(({ data, error, response }) => {
      if (!live) return;
      setLoading(false);
      if (error) return setLoadError(response.status === 404 ? "This invite link is not valid." : problemMessage(error));
      setInfo(data);
    });
    return () => {
      live = false;
    };
  }, [token]);

  const accept = async () => {
    const nameOk = name.trim().length > 0;
    setNameError(nameOk ? undefined : "Your name is required.");
    const passwordOk = password.length >= 8;
    setPasswordError(passwordOk ? undefined : "Password must be at least 8 characters.");
    const confirmOk = confirm === password && confirm.length > 0;
    setConfirmError(confirmOk ? undefined : "Passwords don't match.");
    if (!nameOk || !passwordOk || !confirmOk) return;

    setFormError(undefined);
    const { error, response } = await browserApi.POST("/invites/{token}/accept", {
      params: { path: { token } },
      body: { name: name.trim(), password },
    });
    if (error) {
      if (response.status === 404) return setLoadError("This invite link is not valid.");
      if (response.status === 409) return setLoadError("This invitation has expired. Ask your organization to resend it.");
      return setFormError(problemMessage(error));
    }
    setAccepted(true);
  };

  const header = (
    <>
      <div className="flex items-center gap-3">
        <OrbitMark size={36} />
        <span className="text-2xl font-extrabold">orbit</span>
      </div>
      <h1 className="text-[32px] font-extrabold leading-[1.05]">Join your team</h1>
    </>
  );

  if (loading) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
        {header}
        <p className="text-muted">Loading the invitation…</p>
      </main>
    );
  }

  if (loadError) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
        {header}
        <Alert tone="warning" title={loadError} />
      </main>
    );
  }

  if (accepted) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
        {header}
        <Card>
          <div className="flex flex-col items-center gap-4 py-8 text-center">
            <Shape shape="circle" color={colors.blue} size={48} />
            <h2 className="text-[22px] font-extrabold">Waiting for approval from your organization</h2>
            <p className="text-muted">
              {info?.organization} has your request. You can sign in, but your account opens once an owner approves you.
            </p>
            <Link href="/sign-in" className="inline-flex h-11 items-center justify-center bg-red px-5 text-[15px] font-bold text-paper hover:brightness-95">
              Go to sign in
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  if (!info) return null;

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-6 py-16">
      {header}
      <Card>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-bold uppercase tracking-[0.12em] text-muted">Invited to</span>
          <span className="text-lg font-bold">{info.organization}</span>
          <span className="text-muted">
            {info.email} · {info.role}
          </span>
        </div>
      </Card>
      {info.expired ? (
        <Alert tone="warning" title="This invitation has expired." >
          Invitations last 7 days. Ask your organization to send a new one.
        </Alert>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void accept();
          }}
        >
          {formError ? <Alert tone="error" title={formError} /> : null}
          <Input label="Your full name" value={name} error={nameError} onChange={(e) => setName(e.target.value)} required />
          <Input
            label="Password"
            type="password"
            autoComplete="new-password"
            value={password}
            hint="At least 8 characters."
            error={passwordError}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Input
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            error={confirmError}
            onChange={(e) => setConfirm(e.target.value)}
            required
          />
          <div className="mt-2">
            <Button type="submit">Accept invitation</Button>
          </div>
        </form>
      )}
    </main>
  );
}
