import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useRole } from "@/lib/role";
import { Alert, Button, Card, Checkbox, EmptyState, Input, Skeleton, T } from "@/components/ui";
import { colors, space } from "@/theme";
import {
  authMethods,
  memberRoles,
  methodLabels,
  problemMessage,
  siteCheckLabels,
  siteChecks,
  useAuthPolicy,
  useSaveAuthPolicy,
  type AuthMethod,
  type AuthPolicy,
  type FieldError,
  type MemberRole,
  type SiteCheck,
} from "./api";
import { TwoPane, useIsWide } from "./shell";

const emptyGeofence = { lat: "", lng: "", radiusM: "" };

/** First API error whose location names this field, e.g. "body.geofence.lat". */
const fieldError = (errors: FieldError[] | undefined, where: string) => errors?.find((e) => e.location.includes(where))?.message;

const toggled = <T_,>(list: T_[], key: T_) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key]);

const parseNumber = (s: string) => {
  const n = Number(s);
  return s.trim() !== "" && Number.isFinite(n) ? n : undefined;
};

/**
 * The sign-in policy lives in the API, which enforces it on every sign-in.
 * Only the owner can read or edit it, so every other role gets an explanation.
 */
export function PolicyView() {
  const { role } = useRole();
  const isWide = useIsWide();
  const policy = useAuthPolicy();
  const save = useSaveAuthPolicy();
  const canEdit = role === "owner";

  const [saved, setSaved] = useState<AuthPolicy | null>(null);
  const [draft, setDraft] = useState<AuthPolicy | null>(null);
  const [cidrs, setCidrs] = useState<string[]>([""]);
  const [geofence, setGeofence] = useState(emptyGeofence);
  const [ttl, setTtl] = useState<Record<AuthMethod, string>>({ password: "", badge_qr: "", badge_nfc: "" });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldError[]>();

  const hydrate = (p: AuthPolicy) => {
    setSaved(p);
    setDraft({ ...p });
    setCidrs(p.trustedCidrs?.length ? [...p.trustedCidrs] : [""]);
    setGeofence(
      p.geofence ? { lat: String(p.geofence.lat), lng: String(p.geofence.lng), radiusM: String(p.geofence.radiusM) } : emptyGeofence,
    );
    setTtl({
      password: p.sessionTtlMinutes?.password != null ? String(p.sessionTtlMinutes.password) : "",
      badge_qr: p.sessionTtlMinutes?.badge_qr != null ? String(p.sessionTtlMinutes.badge_qr) : "",
      badge_nfc: p.sessionTtlMinutes?.badge_nfc != null ? String(p.sessionTtlMinutes.badge_nfc) : "",
    });
  };

  if (!canEdit) {
    return (
      <EmptyState
        area="organization"
        title="Owner only"
        body="Only the owner can see and change the sign-in policy."
      />
    );
  }

  if (policy.isPending) {
    return (
      <View style={styles.stack}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} height={44} />
        ))}
      </View>
    );
  }

  if (policy.isError) {
    return (
      <View style={styles.stack}>
        <Alert tone="error" title="Couldn't load the sign-in policy" message={problemMessage(policy.error)} />
        <Button variant="secondary" title="Retry" onPress={() => void policy.refetch()} />
      </View>
    );
  }

  // Seed the draft once the policy arrives (render-phase init, like the web's hydrate-on-load).
  if (policy.data && !draft) {
    hydrate(policy.data);
  }
  if (!draft) {
    return (
      <View style={styles.stack}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} height={44} />
        ))}
      </View>
    );
  }

  const setMethod = (r: MemberRole, m: AuthMethod) => {
    if (!draft) return;
    setDraft({ ...draft, methods: { ...draft.methods, [r]: toggled(draft.methods[r], m) } });
  };

  const setSiteCheck = (r: MemberRole, c: SiteCheck) => {
    if (!draft) return;
    setDraft({ ...draft, siteChecks: { ...draft.siteChecks, [r]: toggled(draft.siteChecks[r], c) } });
  };

  const savePolicy = async () => {
    if (!draft) return;
    setError(null);
    setNotice(null);
    setErrors(undefined);

    const lat = parseNumber(geofence.lat);
    const lng = parseNumber(geofence.lng);
    const radiusM = parseNumber(geofence.radiusM);
    if ((lat !== undefined || lng !== undefined || radiusM !== undefined) && (lat === undefined || lng === undefined || radiusM === undefined)) {
      setError("A geofence needs a latitude, a longitude and a radius.");
      return;
    }
    const network = cidrs.map((c) => c.trim()).filter((c) => c !== "");

    const sessionTtlMinutes: AuthPolicy["sessionTtlMinutes"] = {};
    for (const m of authMethods) {
      if (ttl[m].trim() === "") continue;
      const minutes = parseNumber(ttl[m]);
      if (minutes === undefined || minutes < 1) {
        setError(`Session length for ${methodLabels[m]} must be a number of minutes.`);
        return;
      }
      sessionTtlMinutes[m] = minutes;
    }

    const body: AuthPolicy = {
      methods: draft.methods,
      siteChecks: draft.siteChecks,
      ...(network.length ? { trustedCidrs: network } : {}),
      ...(lat !== undefined ? { geofence: { lat: lat!, lng: lng!, radiusM: radiusM! } } : {}),
      ...(Object.keys(sessionTtlMinutes).length ? { sessionTtlMinutes } : {}),
    };

    try {
      const saved = await save.mutateAsync({ body });
      hydrate(saved);
      setNotice("Sign-in policy saved.");
    } catch (e) {
      const p = e as { errors?: FieldError[] };
      if (p?.errors?.length) setErrors(p.errors);
      setError(`Couldn't save: ${problemMessage(e)}`);
    }
  };

  const methodPane = (
    <Card accent="red" style={styles.stack}>
      <View style={styles.stack}>
        {error ? <Alert tone="error" title="Not saved" message={error} /> : null}
        {notice ? <Alert tone="success" title={notice} message="" /> : null}
      </View>
      {memberRoles.map((r) => (
        <View key={r} style={styles.roleSection}>
          <T variant="h2">{r}</T>
          <T variant="label">Methods</T>
          <View style={styles.checks}>
            {authMethods.map((m) => (
              <Checkbox
                key={m}
                label={methodLabels[m]}
                checked={draft.methods[r].includes(m)}
                onChange={() => setMethod(r, m)}
              />
            ))}
          </View>
          {fieldError(errors, `methods.${r}`) ? <T style={styles.fieldError}>{fieldError(errors, `methods.${r}`)}</T> : null}
          <T variant="label">Where they sign in from</T>
          <View style={styles.checks}>
            {siteChecks.map((c) => (
              <Checkbox
                key={c}
                label={siteCheckLabels[c]}
                checked={draft.siteChecks[r].includes(c)}
                onChange={() => setSiteCheck(r, c)}
              />
            ))}
          </View>
          {fieldError(errors, `siteChecks.${r}`) ? <T style={styles.fieldError}>{fieldError(errors, `siteChecks.${r}`)}</T> : null}
        </View>
      ))}
    </Card>
  );

  const sitePane = (
    <View style={styles.stack}>
      <Card style={styles.stack}>
        <T variant="h2">Trusted networks</T>
        <T style={styles.muted}>Networks the Plant Wi-Fi check accepts, in CIDR form (10.0.0.0/8). Blank means the check is off.</T>
        {cidrs.map((row, i) => (
          <Input
            key={i}
            label={`Network ${cidrs.length > 1 ? i + 1 : ""}`.trimEnd()}
            placeholder="10.0.0.0/8"
            value={row}
            onChangeText={(v) => setCidrs((rows) => rows.map((r, j) => (j === i ? v : r)))}
            error={fieldError(errors, `trustedCidrs.${i}`) ?? (i === 0 ? fieldError(errors, "trustedCidrs") : undefined)}
          />
        ))}
        {cidrs.length > 1 ? <Button variant="ghost" title="Remove last network" onPress={() => setCidrs((rows) => rows.slice(0, -1))} /> : null}
        <Button variant="secondary" title="Add network" onPress={() => setCidrs((rows) => [...rows, ""])} />
      </Card>

      <Card style={styles.stack}>
        <T variant="h2">Geofence</T>
        <T style={styles.muted}>
          The circle the On site (GPS) check accepts: centre and radius in metres. Client-reported location can be
          spoofed — pair it with Plant Wi-Fi.
        </T>
        <Input
          label="Latitude"
          inputMode="decimal"
          placeholder="43.2557"
          value={geofence.lat}
          onChangeText={(v) => setGeofence({ ...geofence, lat: v })}
          error={fieldError(errors, "geofence.lat")}
        />
        <Input
          label="Longitude"
          inputMode="decimal"
          placeholder="-79.8711"
          value={geofence.lng}
          onChangeText={(v) => setGeofence({ ...geofence, lng: v })}
          error={fieldError(errors, "geofence.lng")}
        />
        <Input
          label="Radius (metres)"
          inputMode="numeric"
          placeholder="250"
          value={geofence.radiusM}
          onChangeText={(v) => setGeofence({ ...geofence, radiusM: v })}
          error={fieldError(errors, "geofence.radius")}
        />
      </Card>

      <Card style={styles.stack}>
        <T variant="h2">Session length</T>
        <T style={styles.muted}>Minutes a sign-in method keeps someone signed in. Blank means a 12-hour shift.</T>
        {authMethods.map((m) => (
          <Input
            key={m}
            label={methodLabels[m]}
            inputMode="numeric"
            placeholder="720"
            value={ttl[m]}
            onChangeText={(v) => setTtl({ ...ttl, [m]: v })}
            error={fieldError(errors, `sessionTtlMinutes.${m}`)}
          />
        ))}
      </Card>
    </View>
  );

  return (
    <View style={styles.stack}>
      <View style={styles.buttonRow}>
        <Button variant="ghost" title="Discard" onPress={() => saved && hydrate(saved)} disabled={save.isPending} />
        <Button title="Save changes" disabled={save.isPending} onPress={() => void savePolicy()} />
      </View>
      <TwoPane wide={isWide} left={methodPane} right={isWide ? sitePane : undefined} />
      {!isWide ? sitePane : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space[3] },
  roleSection: { gap: space[2], borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: space[4] },
  checks: { gap: space[2] },
  fieldError: { color: colors.red },
  buttonRow: { flexDirection: "row", justifyContent: "flex-end", gap: space[2] },
  skeleton: { marginBottom: space[2] },
  muted: { color: colors.muted },
});
