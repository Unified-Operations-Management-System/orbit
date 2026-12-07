import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Alert, Button, Card, Input, T } from "@/components/ui";
import { problemMessage, useRefreshHr } from "@/features/hr/api";
import { formatDay, formatTime } from "@/features/hr/format";
import { HrScreen, hrStyles } from "@/features/hr/hr-screen";
import { $api } from "@/lib/api";
import { colors, fonts, minTouch, space } from "@/theme";

// Ask a teammate to cover a shift (SCRUM-15), the same rules as the web. The API lists who
// is free and why the others can't; the supervisor approves the swap.
export default function SwapScreen() {
  const { shiftId } = useLocalSearchParams<{ shiftId: string }>();
  const shift = $api.useQuery("get", "/hr/shifts/{shiftId}", { params: { path: { shiftId } } });
  const people = $api.useQuery("get", "/hr/shifts/{shiftId}/swap-candidates", { params: { path: { shiftId } } });
  const refresh = useRefreshHr();
  const ask = $api.useMutation("post", "/hr/shift-swaps", { onSuccess: refresh });
  const [to, setTo] = useState<string>();
  const [note, setNote] = useState("");

  const sh = shift.data;
  const free = people.data?.filter((c) => c.free) ?? [];
  const taken = people.data?.filter((c) => !c.free) ?? [];
  const picked = to ?? free[0]?.memberId;

  return (
    <HrScreen eyebrow="Shift swap" title="Ask someone to cover" backLabel="Shift">
      {sh ? (
        <Card accent="blue" style={hrStyles.card}>
          <T style={styles.bold}>{formatDay(sh.startsAt)}</T>
          <T>
            {formatTime(sh.startsAt)} – {formatTime(sh.endsAt)} · {sh.station}
          </T>
        </Card>
      ) : null}

      {people.isPending ? (
        <T style={hrStyles.muted}>Checking who is free…</T>
      ) : people.isError ? (
        <Alert tone="error" title="Couldn't check your team" message={problemMessage(people.error)} />
      ) : (
        <>
          {free.length === 0 ? <Alert tone="warning" title="Nobody on your team is free" message="Ask your supervisor to find cover." /> : <T variant="label">Hand it to</T>}
          {free.map((c) => (
            <Pressable
              key={c.memberId}
              role="radio"
              accessibilityState={{ checked: picked === c.memberId }}
              accessibilityLabel={c.name}
              onPress={() => setTo(c.memberId)}
              style={[styles.option, picked === c.memberId && styles.picked]}
            >
              <View style={[styles.dot, picked === c.memberId && styles.dotOn]} />
              <T>{c.name}</T>
            </Pressable>
          ))}
          {taken.length ? (
            <View style={{ gap: space[1] }}>
              <T variant="label">Can&apos;t take it</T>
              {taken.map((c) => (
                <T key={c.memberId} style={hrStyles.muted}>
                  {c.reason}
                </T>
              ))}
            </View>
          ) : null}
        </>
      )}

      {free.length ? <Input label="Note (optional)" placeholder="e.g. I have an exam that afternoon" value={note} onChangeText={setNote} maxLength={500} /> : null}
      {ask.error ? <Alert tone="error" title="Not sent" message={problemMessage(ask.error)} /> : null}
      {ask.data ? (
        <>
          <Alert tone="success" title="Request sent" message={`${ask.data.toName} will take it if your supervisor approves.`} />
          <Button variant="secondary" title="Back to shift" onPress={() => router.back()} />
        </>
      ) : (
        <Button
          title={ask.isPending ? "Sending…" : "Send request"}
          disabled={ask.isPending || !picked}
          onPress={() => picked && ask.mutate({ body: { shiftId, toMemberId: picked, note: note.trim() } })}
        />
      )}
    </HrScreen>
  );
}

const styles = StyleSheet.create({
  bold: { fontFamily: fonts.bold },
  option: { minHeight: minTouch, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[3], borderWidth: 1, borderColor: colors.line },
  picked: { borderColor: colors.ink },
  dot: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.ink },
  dotOn: { backgroundColor: colors.ink },
});
