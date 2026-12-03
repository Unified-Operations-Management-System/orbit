import { router } from "expo-router";
import { StyleSheet, View } from "react-native";

import { Alert, Button, EmptyState, ListRow, T } from "@/components/ui";
import { problemMessage, useRefreshHr } from "@/features/hr/api";
import { formatDay, formatDays, formatTime } from "@/features/hr/format";
import { HrScreen, Tag, hrStyles } from "@/features/hr/hr-screen";
import { $api } from "@/lib/api";
import { colors, fonts, space } from "@/theme";

// Supervisor approvals on mobile, the same queues as the web HR page: correction requests
// and time-off requests waiting for review, scoped by the API (a supervisor's team, the
// owner's company).
export default function Approvals() {
  const queue = $api.useQuery("get", "/hr/time-corrections", { params: { query: { status: "Pending" } } });
  const items = queue.data ?? [];
  const leave = $api.useQuery("get", "/hr/time-off", { params: { query: { status: "Pending" } } });
  const refresh = useRefreshHr();
  const approve = $api.useMutation("post", "/hr/time-off/{timeOffId}/approve", { onSuccess: refresh });
  const reject = $api.useMutation("post", "/hr/time-off/{timeOffId}/reject", { onSuccess: refresh });
  const deciding = approve.isPending || reject.isPending;
  const decideError = approve.error ?? reject.error;
  const swaps = $api.useQuery("get", "/hr/shift-swaps", { params: { query: { status: "Pending" } } });
  const approveSwap = $api.useMutation("post", "/hr/shift-swaps/{swapId}/approve", { onSuccess: refresh });
  const rejectSwap = $api.useMutation("post", "/hr/shift-swaps/{swapId}/reject", { onSuccess: refresh });
  const swapping = approveSwap.isPending || rejectSwap.isPending;
  const swapError = approveSwap.error ?? rejectSwap.error;

  return (
    <HrScreen eyebrow="HR" title="Approvals" backLabel="Home">
      {queue.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : queue.isError ? (
        <>
          <Alert tone="error" title="Couldn't load requests" message={problemMessage(queue.error)} />
          <Button variant="secondary" title="Retry" onPress={() => queue.refetch()} />
        </>
      ) : items.length === 0 ? (
        <EmptyState area="hr" title="Nothing waiting for review" body="New correction requests from your team show up here." />
      ) : (
        <>
          <T style={hrStyles.muted}>
            {items.length} waiting for review. Tap one to approve or reject it.
          </T>
          <View style={hrStyles.rule}>
            {items.map((c) => (
              <ListRow
                key={c.id}
                title={`${c.memberName} · ${formatDay(c.clockIn)}`}
                subtitle={`Asks for ${formatTime(c.clockIn)} – ${formatTime(c.clockOut)}`}
                right={c.punchClockIn ? <T>→</T> : <Tag shape="square" color={colors.red} textColor={colors.red} label="Missing" />}
                onPress={() => router.push({ pathname: "/hr/approval/[correctionId]", params: { correctionId: c.id } })}
              />
            ))}
          </View>
        </>
      )}

      <T variant="h2" style={{ marginTop: 24 }}>
        Time off
      </T>
      {decideError ? <Alert tone="error" title="Not saved" message={problemMessage(decideError)} /> : null}
      {leave.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : leave.isError ? (
        <Alert tone="error" title="Couldn't load time off" message={problemMessage(leave.error)} />
      ) : !leave.data.length ? (
        <EmptyState area="hr" title="No time off to review" body="Time-off requests from your team show up here." />
      ) : (
        <View style={hrStyles.rule}>
          {leave.data.map((t) => (
            <View key={t.id} style={styles.item}>
              <T style={styles.bold}>
                {t.memberName} · {formatDays(t.startsAt, t.endsAt)}
              </T>
              <T style={hrStyles.muted}>
                {t.kind}
                {t.note ? ` · ${t.note}` : ""}
              </T>
              {/* Approving doesn't move shifts; reassign them on the web schedule. */}
              {t.shiftsAffected ? (
                <Tag shape="triangle" color={colors.yellow} label={`${t.shiftsAffected} scheduled shift${t.shiftsAffected === 1 ? "" : "s"} to cover`} />
              ) : null}
              <View style={styles.actions}>
                <View style={styles.flex}>
                  <Button variant="secondary" title="Reject" disabled={deciding} onPress={() => reject.mutate({ params: { path: { timeOffId: t.id } } })} />
                </View>
                <View style={styles.flex}>
                  <Button title="Approve" disabled={deciding} onPress={() => approve.mutate({ params: { path: { timeOffId: t.id } } })} />
                </View>
              </View>
            </View>
          ))}
        </View>
      )}

      <T variant="h2" style={{ marginTop: 24 }}>
        Shift swaps
      </T>
      {swapError ? <Alert tone="error" title="Not saved" message={problemMessage(swapError)} /> : null}
      {swaps.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : swaps.isError ? (
        <Alert tone="error" title="Couldn't load shift swaps" message={problemMessage(swaps.error)} />
      ) : !swaps.data.length ? (
        <EmptyState area="hr" title="No swaps to review" body="When someone asks a teammate to cover a shift, it shows up here." />
      ) : (
        <View style={hrStyles.rule}>
          {swaps.data.map((w) => (
            <View key={w.id} style={styles.item}>
              <T style={styles.bold}>
                {formatDay(w.shift.startsAt)} · {formatTime(w.shift.startsAt)} – {formatTime(w.shift.endsAt)}
              </T>
              <T>
                {w.fromName} → {w.toName}
              </T>
              <T style={hrStyles.muted}>
                {w.shift.station}
                {w.note ? ` · ${w.note}` : ""}
              </T>
              <View style={styles.actions}>
                <View style={styles.flex}>
                  <Button variant="secondary" title="Reject" disabled={swapping} onPress={() => rejectSwap.mutate({ params: { path: { swapId: w.id } } })} />
                </View>
                <View style={styles.flex}>
                  <Button title="Approve" disabled={swapping} onPress={() => approveSwap.mutate({ params: { path: { swapId: w.id } } })} />
                </View>
              </View>
            </View>
          ))}
        </View>
      )}
    </HrScreen>
  );
}

const styles = StyleSheet.create({
  item: { gap: space[1], paddingVertical: space[3], borderBottomWidth: 1, borderBottomColor: colors.line },
  bold: { fontFamily: fonts.bold },
  actions: { flexDirection: "row", gap: space[2], marginTop: space[1] },
  flex: { flex: 1 },
});
