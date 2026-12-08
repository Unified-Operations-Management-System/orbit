import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Alert, Button, Card, EmptyState, Input, QuantityInput, Segmented, T } from "@/components/ui";
import { problemMessage, timeOffKinds, useRefreshHr, type TimeOffKind } from "@/features/hr/api";
import { addDays, formatDay, formatDays } from "@/features/hr/format";
import { HrScreen, StatusTag, hrStyles } from "@/features/hr/hr-screen";
import { $api } from "@/lib/api";
import { colors, fonts, minTouch, space } from "@/theme";

const midnight = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
};

// Time off on mobile (SCRUM-16), the same rules as the web: ask for whole days with a kind
// and an optional note, see each request's status, and withdraw one while it's pending.
// The API checks the dates and overlaps; the screen shows its answer.
export default function TimeOffScreen() {
  const list = $api.useQuery("get", "/hr/time-off");
  const balance = $api.useQuery("get", "/hr/time-off/balance");
  const refresh = useRefreshHr();
  const ask = $api.useMutation("post", "/hr/time-off", { onSuccess: refresh });
  const withdraw = $api.useMutation("post", "/hr/time-off/{timeOffId}/withdraw", { onSuccess: refresh });

  const [first, setFirst] = useState(() => addDays(midnight(), 1));
  const [days, setDays] = useState(1);
  const [kind, setKind] = useState<TimeOffKind>("Vacation");
  const [note, setNote] = useState("");

  const today = midnight();
  const end = addDays(first, days);
  const items = [...(list.data ?? [])].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

  function send() {
    ask.mutate(
      { body: { startsAt: first.toISOString(), endsAt: end.toISOString(), kind, note: note.trim() } },
      { onSuccess: () => setNote("") },
    );
  }

  return (
    <HrScreen eyebrow="HR" title="Time off" backLabel="Home">
      {/* SCRUM-20: what's left this year; pending days are held until they're reviewed. */}
      {balance.data ? (
        <View style={styles.balances}>
          {balance.data.balances.map((b) => (
            <View key={b.kind} style={styles.balance}>
              <T variant="label">{b.kind}</T>
              <T variant="h2">{b.remaining}</T>
              <T style={hrStyles.muted}>of {b.allowed} left</T>
              {b.pending ? <T style={hrStyles.muted}>{b.pending} pending</T> : null}
            </View>
          ))}
        </View>
      ) : null}
      <Card style={hrStyles.card}>
        <T variant="label">Ask for time off</T>
        <View style={styles.dateRow}>
          <Pressable
            role="button"
            accessibilityLabel="Earlier day"
            disabled={first <= today}
            onPress={() => setFirst(addDays(first, -1))}
            style={[styles.arrow, first <= today && styles.disabled]}
          >
            <T style={styles.glyph}>‹</T>
          </Pressable>
          <View style={styles.dateValue}>
            <T variant="label">First day</T>
            <T variant="h2">{formatDay(first)}</T>
          </View>
          <Pressable role="button" accessibilityLabel="Later day" onPress={() => setFirst(addDays(first, 1))} style={styles.arrow}>
            <T style={styles.glyph}>›</T>
          </Pressable>
        </View>
        <QuantityInput label="Days" value={days} onChange={setDays} min={1} max={30} />
        <T style={hrStyles.muted}>{formatDays(first, end)}</T>
        <Segmented options={timeOffKinds.map((k) => ({ value: k, label: k }))} value={kind} onChange={(v) => setKind(v as TimeOffKind)} />
        <Input label="Note (optional)" placeholder="e.g. Family wedding out of town" value={note} onChangeText={setNote} maxLength={500} />
        {ask.error ? <Alert tone="error" title="Not sent" message={problemMessage(ask.error)} /> : null}
        {ask.data && !ask.isPending ? (
          <Alert tone="success" title="Request sent" message={`${ask.data.kind} on ${formatDays(ask.data.startsAt, ask.data.endsAt)}. Your supervisor will review it.`} />
        ) : null}
        <Button title={ask.isPending ? "Sending…" : "Send request"} disabled={ask.isPending} onPress={send} />
      </Card>

      <T variant="h2" style={{ marginTop: space[4] }}>
        My requests
      </T>
      {withdraw.error ? <Alert tone="error" title="Couldn't withdraw" message={problemMessage(withdraw.error)} /> : null}
      {list.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : list.isError ? (
        <>
          <Alert tone="error" title="Couldn't load time off" message={problemMessage(list.error)} />
          <Button variant="secondary" title="Retry" onPress={() => list.refetch()} />
        </>
      ) : items.length === 0 ? (
        <EmptyState area="hr" title="No time-off requests" body="Requests you send here or on the web show up with their status." />
      ) : (
        <View style={hrStyles.rule}>
          {items.map((t) => (
            <View key={t.id} style={styles.item}>
              <View style={styles.itemText}>
                <T style={styles.itemTitle}>{formatDays(t.startsAt, t.endsAt)}</T>
                <T style={hrStyles.muted}>
                  {t.kind}
                  {t.note ? ` · ${t.note}` : ""}
                </T>
              </View>
              <View style={styles.itemSide}>
                <StatusTag status={t.status} />
                {t.status === "Pending" ? (
                  <Button
                    variant="ghost"
                    title="Withdraw"
                    disabled={withdraw.isPending}
                    onPress={() => withdraw.mutate({ params: { path: { timeOffId: t.id } } })}
                  />
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}
    </HrScreen>
  );
}

const styles = StyleSheet.create({
  dateRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  arrow: { minWidth: minTouch, minHeight: minTouch, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.line },
  disabled: { opacity: 0.4 },
  glyph: { fontFamily: fonts.bold, fontSize: 22 },
  dateValue: { flex: 1, alignItems: "center" },
  item: { flexDirection: "row", gap: space[3], paddingVertical: space[3], borderBottomWidth: 1, borderBottomColor: colors.line },
  itemText: { flex: 1, gap: space[1] },
  itemTitle: { fontFamily: fonts.bold },
  itemSide: { alignItems: "flex-end", gap: space[1] },
  balances: { flexDirection: "row", gap: space[2] },
  balance: { flex: 1, gap: 2, padding: space[3], borderWidth: 1, borderColor: colors.line },
});
