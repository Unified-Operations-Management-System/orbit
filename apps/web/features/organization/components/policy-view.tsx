"use client";

import { useEffect, useState } from "react";
import type { components, MemberRole, Problem } from "@orbit/api-client";
import { Alert, Button, Checkbox, Input, Panel } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { useCan } from "@/lib/permissions";
import { authHeaders, useRole } from "@/lib/role";
import { memberRoles, methodLabels, siteCheckLabels } from "../mock-data";

type FieldError = components["schemas"]["FieldError"];
type AuthMethod = components["schemas"]["AuthMethod"];
type SiteCheck = components["schemas"]["SiteCheck"];
type AuthPolicy = components["schemas"]["AuthPolicy"];

const authMethods = Object.keys({ password: true, badge_qr: true, badge_nfc: true } satisfies Record<AuthMethod, true>) as AuthMethod[];
const siteChecks = Object.keys({ network: true, location: true, kiosk_device: true } satisfies Record<SiteCheck, true>) as SiteCheck[];

const problemMessage = (p: Problem | undefined) => p?.errors?.[0]?.message ?? p?.detail ?? "Something went wrong.";

// First API error whose location names this field, e.g. "body.geofence.lat".
const fieldError = (errors: FieldError[] | undefined, where: string) =>
  errors?.find((e) => e.location.includes(where))?.message;

const emptyGeofence = { lat: "", lng: "", radiusM: "" };

// The sign-in policy lives in the API, which enforces it on every sign-in. Only
// the owner edits. Methods say how each role proves who they are; site checks
// say where they may sign in from.
export function PolicyView() {
  const { role } = useRole();
  const canEdit = useCan("company.edit");
  const [saved, setSaved] = useState<AuthPolicy | null>(null);
  const [draft, setDraft] = useState<AuthPolicy | null>(null);
  const [cidrs, setCidrs] = useState<string[]>([]);
  const [geofence, setGeofence] = useState(emptyGeofence);
  const [ttl, setTtl] = useState<Record<AuthMethod, string>>({ password: "", badge_qr: "", badge_nfc: "" });
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [errors, setErrors] = useState<FieldError[]>();

  const hydrate = (p: AuthPolicy) => {
    setSaved(p);
    setDraft({ ...p });
    setCidrs(p.trustedCidrs?.length ? [...p.trustedCidrs] : [""]);
    setGeofence(
      p.geofence
        ? { lat: String(p.geofence.lat), lng: String(p.geofence.lng), radiusM: String(p.geofence.radiusM) }
        : emptyGeofence,
    );
    setTtl({
      password: p.sessionTtlMinutes?.password != null ? String(p.sessionTtlMinutes.password) : "",
      badge_qr: p.sessionTtlMinutes?.badge_qr != null ? String(p.sessionTtlMinutes.badge_qr) : "",
      badge_nfc: p.sessionTtlMinutes?.badge_nfc != null ? String(p.sessionTtlMinutes.badge_nfc) : "",
    });
  };

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/auth/policy", { headers: authHeaders(role) }).then(({ data, error }) => {
      if (!live) return;
      if (error) return setNotice({ tone: "error", text: problemMessage(error) });
      hydrate(data);
    });
    return () => {
      live = false;
    };
  }, [role]);

  if (!draft || !saved) {
    return (
      <Panel title="Sign-in" className="flex-1">
        {notice ? <Alert tone={notice.tone} title={notice.text} /> : null}
      </Panel>
    );
  }

  const toggled = <T,>(list: T[], key: T) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key]);

  const setMethod = (r: MemberRole, m: AuthMethod) =>
    setDraft({ ...draft, methods: { ...draft.methods, [r]: toggled(draft.methods[r], m) } });

  const setSiteCheck = (r: MemberRole, c: SiteCheck) =>
    setDraft({ ...draft, siteChecks: { ...draft.siteChecks, [r]: toggled(draft.siteChecks[r], c) } });

  const setCidr = (i: number, value: string) => setCidrs((rows) => rows.map((r, j) => (j === i ? value : r)));

  const parseNumber = (s: string) => {
    const n = Number(s);
    return s.trim() !== "" && Number.isFinite(n) ? n : undefined;
  };

  const save = async () => {
    if (!role) return;
    setErrors(undefined);
    setNotice(null);

    const lat = parseNumber(geofence.lat);
    const lng = parseNumber(geofence.lng);
    const radiusM = parseNumber(geofence.radiusM);
    if ((lat !== undefined || lng !== undefined || radiusM !== undefined) && (lat === undefined || lng === undefined || radiusM === undefined)) {
      return setNotice({ tone: "error", text: "A geofence needs a latitude, a longitude and a radius." });
    }
    const network = cidrs.map((c) => c.trim()).filter((c) => c !== "");

    const sessionTtlMinutes: AuthPolicy["sessionTtlMinutes"] = {};
    for (const m of authMethods) {
      if (ttl[m].trim() === "") continue;
      const minutes = parseNumber(ttl[m]);
      if (minutes === undefined || minutes < 1) return setNotice({ tone: "error", text: `Session length for ${methodLabels[m]} must be a number of minutes.` });
      sessionTtlMinutes[m] = minutes;
    }

    const body: AuthPolicy = {
      methods: draft.methods,
      siteChecks: draft.siteChecks,
      ...(network.length ? { trustedCidrs: network } : {}),
      ...(lat !== undefined ? { geofence: { lat: lat!, lng: lng!, radiusM: radiusM! } } : {}),
      ...(Object.keys(sessionTtlMinutes).length ? { sessionTtlMinutes } : {}),
    };

    const { data, error } = await browserApi.PUT("/auth/policy", { headers: authHeaders(role), body });
    if (error) {
      if (error.errors?.length) setErrors(error.errors);
      return setNotice({ tone: "error", text: `Couldn't save: ${problemMessage(error)}` });
    }
    hydrate(data);
    setNotice({ tone: "success", text: "Sign-in policy saved." });
  };

  const policy = draft;

  return (
    <div className="grid flex-1 flex-col gap-6 lg:min-h-0 lg:grid-cols-2">
      <Panel
        title="Sign-in methods"
        className="flex-1 lg:min-h-0"
        actions={
          canEdit ? (
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => saved && hydrate(saved)}>Discard</Button>
              <Button onClick={() => void save()}>Save changes</Button>
            </div>
          ) : null
        }
      >
        {notice ? (
          <div className="mb-3">
            <Alert tone={notice.tone} title={notice.text} />
          </div>
        ) : null}
        {!canEdit ? <p className="mb-3 text-sm text-muted">Only the owner can change the sign-in policy.</p> : null}
        <div className="flex flex-col gap-6">
          {memberRoles.map((r) => {
            const methodsError = fieldError(errors, `methods.${r}`);
            const checksError = fieldError(errors, `siteChecks.${r}`);
            return (
              <section key={r} aria-label={`${r} sign-in`} className="border-b border-line pb-5">
                <h3 className="mb-3 text-lg font-bold">{r}</h3>
                <div className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-muted">Methods</div>
                <div className="flex flex-col gap-2">
                  {authMethods.map((m) => (
                    <Checkbox
                      key={m}
                      label={methodLabels[m]}
                      checked={policy.methods[r].includes(m)}
                      disabled={!canEdit}
                      onChange={() => setMethod(r, m)}
                    />
                  ))}
                </div>
                {methodsError ? <p className="mt-1 text-sm text-red">{methodsError}</p> : null}
                <div className="mb-2 mt-4 text-xs font-bold uppercase tracking-[0.12em] text-muted">Where they sign in from</div>
                <div className="flex flex-col gap-2">
                  {siteChecks.map((c) => (
                    <Checkbox
                      key={c}
                      label={siteCheckLabels[c]}
                      checked={policy.siteChecks[r].includes(c)}
                      disabled={!canEdit}
                      onChange={() => setSiteCheck(r, c)}
                    />
                  ))}
                </div>
                {checksError ? <p className="mt-1 text-sm text-red">{checksError}</p> : null}
              </section>
            );
          })}
        </div>
      </Panel>

      <div className="flex flex-col gap-6 lg:min-h-0">
        <Panel title="Trusted networks" className="flex-1 lg:min-h-0">
          <p className="mb-3 text-sm text-muted">
            Networks the Plant Wi-Fi check accepts, in CIDR form (10.0.0.0/8). Blank means the check is off.
          </p>
          <div className="flex flex-col gap-3">
            {cidrs.map((row, i) => (
              <div key={i} className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Network"
                    aria-label={`Network ${i + 1}`}
                    placeholder="10.0.0.0/8"
                    value={row}
                    disabled={!canEdit}
                    error={fieldError(errors, `trustedCidrs.${i}`) ?? (i === 0 ? fieldError(errors, "trustedCidrs") : undefined)}
                    onChange={(e) => setCidr(i, e.target.value)}
                  />
                </div>
                {canEdit && cidrs.length > 1 ? (
                  <Button variant="ghost" onClick={() => setCidrs((rows) => rows.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                ) : null}
              </div>
            ))}
            {canEdit ? (
              <Button variant="secondary" onClick={() => setCidrs((rows) => [...rows, ""])}>
                Add network
              </Button>
            ) : null}
          </div>
        </Panel>

        <Panel title="Geofence" className="flex-1 lg:min-h-0">
          <p className="mb-3 text-sm text-muted">
            The circle the On site (GPS) check accepts: centre and radius in metres. Client-reported location can be
            spoofed — pair it with Plant Wi-Fi.
          </p>
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Latitude"
                inputMode="decimal"
                placeholder="43.2557"
                value={geofence.lat}
                disabled={!canEdit}
                error={fieldError(errors, "geofence.lat")}
                onChange={(e) => setGeofence({ ...geofence, lat: e.target.value })}
              />
              <Input
                label="Longitude"
                inputMode="decimal"
                placeholder="-79.8711"
                value={geofence.lng}
                disabled={!canEdit}
                error={fieldError(errors, "geofence.lng")}
                onChange={(e) => setGeofence({ ...geofence, lng: e.target.value })}
              />
            </div>
            <Input
              label="Radius (metres)"
              inputMode="numeric"
              placeholder="250"
              value={geofence.radiusM}
              disabled={!canEdit}
              error={fieldError(errors, "geofence.radius")}
              onChange={(e) => setGeofence({ ...geofence, radiusM: e.target.value })}
            />
          </div>
        </Panel>

        <Panel title="Session length" className="flex-1 lg:min-h-0">
          <p className="mb-3 text-sm text-muted">Minutes a sign-in method keeps someone signed in. Blank means a 12-hour shift.</p>
          <div className="flex flex-col gap-3">
            {authMethods.map((m) => (
              <Input
                key={m}
                label={methodLabels[m]}
                inputMode="numeric"
                placeholder="720"
                value={ttl[m]}
                disabled={!canEdit}
                error={fieldError(errors, `sessionTtlMinutes.${m}`)}
                onChange={(e) => setTtl({ ...ttl, [m]: e.target.value })}
              />
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
