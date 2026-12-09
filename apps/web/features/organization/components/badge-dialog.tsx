"use client";

import { useState } from "react";
import type { Member, Problem } from "@orbit/api-client";
import { Alert, Button, Dialog, Input } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";

// First field error, else the problem's detail.
const problemMessage = (p: Problem | undefined) => p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";

// Owner-only badge panel. The API returns the QR secret once on issue and never
// again, so the credential stays on screen until the dialog closes: print it or
// write it down before clicking Done.
export function BadgeDialog({
  member,
  headers,
  open,
  onClose,
}: {
  member: Member;
  headers: { Authorization: string };
  open: boolean;
  onClose: () => void;
}) {
  const [pin, setPin] = useState("");
  const [nfcUid, setNfcUid] = useState("");
  const [credential, setCredential] = useState<{ badgeCode: string; qrPayload: string; pin: string }>();
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const issue = async () => {
    if (!/^[0-9]{4,6}$/.test(pin)) return setError("Choose a PIN of 4 to 6 digits.");
    setBusy(true);
    const { data, error } = await browserApi.POST("/members/{memberId}/badge", {
      headers,
      params: { path: { memberId: member.id } },
      body: { pin },
    });
    setBusy(false);
    if (error) return setError(problemMessage(error));
    setError(undefined);
    setNotice(undefined);
    setPin("");
    setCredential({ ...data, pin });
  };

  const saveNfc = async () => {
    if (!nfcUid.trim()) return setError("Enter the tag UID.");
    setBusy(true);
    const { error } = await browserApi.PUT("/members/{memberId}/badge/nfc", {
      headers,
      params: { path: { memberId: member.id } },
      body: { uid: nfcUid.trim() },
    });
    setBusy(false);
    if (error) return setError(problemMessage(error));
    setError(undefined);
    setNfcUid("");
    setNotice("NFC tag saved.");
  };

  const revoke = async () => {
    setBusy(true);
    const { error } = await browserApi.DELETE("/members/{memberId}/badge", {
      headers,
      params: { path: { memberId: member.id } },
    });
    setBusy(false);
    setConfirmingRevoke(false);
    if (error) return setError(problemMessage(error));
    setError(undefined);
    setCredential(undefined);
    setNotice(`${member.name}'s badge was revoked.`);
  };

  return (
    <Dialog open={open} onClose={onClose} title={`Badge — ${member.name}`}>
      <div className="flex flex-col gap-4">
        {error ? <Alert tone="error" title={error} /> : null}
        {notice ? <Alert tone="success" title={notice} /> : null}

        {credential ? (
          <div className="flex flex-col gap-2 border border-line bg-surface p-4">
            <p className="text-muted">This is the only time the QR secret is shown. Print the payload or write it down now.</p>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">QR payload</p>
              <p className="break-all font-mono text-sm">{credential.qrPayload}</p>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">Badge code</p>
              <p className="break-all font-mono text-sm">{credential.badgeCode}</p>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">PIN</p>
              <p className="font-mono text-sm">{credential.pin}</p>
            </div>
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <Input
            label="Badge PIN"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            inputMode="numeric"
            maxLength={6}
            hint="4 to 6 digits, known only to the member. Issuing rotates any existing badge."
          />
          <div>
            <Button onClick={() => void issue()} disabled={busy}>
              {credential ? "Reissue badge" : "Issue badge"}
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <Input label="NFC tag UID" value={nfcUid} onChange={(e) => setNfcUid(e.target.value)} placeholder="04:A1:B2:C3:D4" />
          <div>
            <Button variant="secondary" onClick={() => void saveNfc()} disabled={busy}>
              Save NFC tag
            </Button>
          </div>
        </div>

        <div className="flex justify-between gap-2 border-t border-line pt-4">
          {confirmingRevoke ? (
            <Button variant="ghost" onClick={() => void revoke()} disabled={busy}>
              Confirm revoke
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmingRevoke(true)} disabled={busy}>
              Revoke badge
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
