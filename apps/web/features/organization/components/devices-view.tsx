"use client";

import { useEffect, useState } from "react";
import type { components, Problem } from "@orbit/api-client";
import { Alert, Button, DataTable, Dialog, EmptyState, Input, Panel, Skeleton } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";

type KioskDevice = components["schemas"]["KioskDevice"];
type KioskDeviceIssued = components["schemas"]["KioskDeviceIssued"];

const problemMessage = (p: Problem | undefined) => p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";

const registeredAt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// Shared tablets live in the API (Owner only): list, register (returns a
// one-time token) and revoke are all real endpoints — no local mock data.
export function DevicesView() {
  const { role } = useRole();
  const [devices, setDevices] = useState<KioskDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string }>();
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<KioskDeviceIssued>();
  const [revoking, setRevoking] = useState<KioskDevice | null>(null);

  const refresh = () => {
    if (!role) return;
    void browserApi.GET("/kiosk/devices", { headers: authHeaders(role) }).then(({ data, error }) => {
      if (error) return setLoadError(problemMessage(error));
      setLoadError(undefined);
      setDevices(data);
    });
  };

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/kiosk/devices", { headers: authHeaders(role) }).then(({ data, error }) => {
      if (!live) return;
      setLoading(false);
      if (error) return setLoadError(problemMessage(error));
      setLoadError(undefined);
      setDevices(data);
    });
    return () => {
      live = false;
    };
  }, [role]);

  const register = async () => {
    if (!role) return;
    const trimmed = name.trim();
    if (!trimmed) return setError("Enter a device name.");
    setBusy(true);
    setError(undefined);
    const { data, error } = await browserApi.POST("/kiosk/devices", { headers: authHeaders(role), body: { name: trimmed } });
    setBusy(false);
    if (error) return setError(problemMessage(error));
    setIssued(data);
    setName("");
    refresh();
  };

  const revoke = async () => {
    if (!role || !revoking) return;
    const target = revoking;
    setRevoking(null);
    const { error } = await browserApi.DELETE("/kiosk/devices/{id}", { headers: authHeaders(role), params: { path: { id: target.id } } });
    if (error) return setNotice({ tone: "error", text: `Couldn't revoke ${target.name}: ${problemMessage(error)}` });
    setNotice({ tone: "success", text: `${target.name} was revoked.` });
    refresh();
  };

  const closeRegister = () => {
    setRegistering(false);
    setIssued(undefined);
    setName("");
    setError(undefined);
  };

  return (
    <Panel title="Devices" className="flex-1" actions={<Button onClick={() => setRegistering(true)}>Register device</Button>}>
      {notice ? (
        <div className="mb-3">
          <Alert tone={notice.tone} title={notice.text} />
        </div>
      ) : null}
      {loading ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : loadError ? (
        <Alert tone="error" title={loadError} />
      ) : devices.length === 0 ? (
        <EmptyState
          area="organization"
          title="No registered devices"
          body="Register a shared tablet so floor staff can sign in with a badge."
        />
      ) : (
        <DataTable
          stickyHeader
          rowKey={(d) => d.id}
          rows={devices}
          columns={[
            {
              key: "device",
              header: "Device",
              render: (d) => (
                <div>
                  <div className="font-medium">{d.name}</div>
                  <div className="text-sm text-muted">{d.id}</div>
                </div>
              ),
            },
            { key: "registered", header: "Registered", render: (d) => registeredAt.format(new Date(d.createdAt)) },
            {
              key: "actions",
              header: "",
              align: "right",
              render: (d) => (
                <Button variant="ghost" onClick={() => setRevoking(d)}>
                  Revoke
                </Button>
              ),
            },
          ]}
        />
      )}

      <Dialog open={registering} onClose={closeRegister} title="Register device">
        {issued ? (
          <div className="flex flex-col gap-4">
            <p className="text-muted">Enter this code on the device. It is shown once and never stored.</p>
            <p className="text-center text-[32px] font-extrabold tracking-widest">{issued.deviceToken}</p>
            <div className="flex justify-end">
              <Button onClick={closeRegister}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <Input label="Device name" value={name} onChange={(e) => setName(e.target.value)} error={error} required />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeRegister}>
                Cancel
              </Button>
              <Button onClick={() => void register()} disabled={busy}>
                Register device
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog open={!!revoking} onClose={() => setRevoking(null)} title="Revoke device?">
        <p className="text-muted">
          This device is signed out right away and can&apos;t be used again until it&apos;s registered.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setRevoking(null)}>
            Cancel
          </Button>
          <Button onClick={() => void revoke()}>Revoke device</Button>
        </div>
      </Dialog>
    </Panel>
  );
}
