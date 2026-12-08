import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Alert, Button, Input, Segmented, T } from "@/components/ui";
import { problemMessage, useRefreshHr, type DayAvailability } from "@/features/hr/api";
import { clockMinutes, clockText, formatMinutes, parseTime } from "@/features/hr/format";
import { HrScreen, hrStyles } from "@/features/hr/hr-screen";
import { $api } from "@/lib/api";
import { colors, fonts, space } from "@/theme";

const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

type Mode = "all" | "hours" | "off";
type Row = { weekday: number; mode: Mode; from: string; to: string };

const toRow = (d: DayAvailability): Row => ({
  weekday: d.weekday,
  mode: !d.available ? "off" : d.from === "00:00" && d.to === "24:00" ? "all" : "hours",
  from: d.available && d.from !== "00:00" ? formatMinutes(clockMinutes(d.from)) : "8:00 AM",
  to: d.available && d.to !== "24:00" ? formatMinutes(clockMinutes(d.to)) : "4:00 PM",
});

// Availability on mobile (SCRUM-12), the same rules as the web: for each day, all day, only
// some hours, or not at all. Supervisors can't schedule a shift outside it.
export default function AvailabilityScreen() {
  const week = $api.useQuery("get", "/hr/availability");
  const refresh = useRefreshHr();
  const save = $api.useMutation("put", "/hr/availability", { onSuccess: refresh });
  // The saved week until the employee changes something.
  const [edits, setEdits] = useState<Row[] | null>(null);
  const [tried, setTried] = useState(false);
  const rows = edits ?? week.data?.days.map(toRow) ?? [];

  const change = (i: number, patch: Partial<Row>) => setEdits(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const badTimes = rows.some((r) => r.mode === "hours" && (parseTime(r.from) === null || parseTime(r.to) === null));

  function send() {
    setTried(true);
    if (badTimes) return;
    const days = rows.map((r) => {
      if (r.mode !== "hours") return { weekday: r.weekday, available: r.mode === "all", from: "00:00", to: "24:00" };
      const to = parseTime(r.to) ?? 0;
      return { weekday: r.weekday, available: true, from: clockText(parseTime(r.from) ?? 0), to: clockText(to === 0 ? 1440 : to) };
    });
    save.mutate({ body: { days } });
  }

  return (
    <HrScreen eyebrow="HR" title="Availability" backLabel="Home">
      <T style={hrStyles.muted}>When can you work? Your supervisor plans the schedule around it.</T>
      {week.isPending ? (
        <T style={hrStyles.muted}>Loading…</T>
      ) : week.isError ? (
        <Alert tone="error" title="Couldn't load your availability" message={problemMessage(week.error)} />
      ) : (
        <View style={hrStyles.rule}>
          {rows.map((r, i) => (
            <View key={r.weekday} style={styles.day}>
              <T style={styles.name}>{dayNames[r.weekday - 1]}</T>
              <Segmented
                options={[
                  { value: "all", label: "All day" },
                  { value: "hours", label: "Some hours" },
                  { value: "off", label: "Off" },
                ]}
                value={r.mode}
                onChange={(v) => change(i, { mode: v as Mode })}
              />
              {r.mode === "hours" ? (
                <View style={styles.hours}>
                  <View style={styles.flex}>
                    <Input
                      label={`${dayNames[r.weekday - 1]} from`}
                      value={r.from}
                      onChangeText={(t) => change(i, { from: t })}
                      error={tried && parseTime(r.from) === null ? "Like 8:00 AM" : undefined}
                    />
                  </View>
                  <View style={styles.flex}>
                    <Input
                      label="to"
                      value={r.to}
                      onChangeText={(t) => change(i, { to: t })}
                      error={tried && parseTime(r.to) === null ? "Like 4:00 PM" : undefined}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      )}
      {save.error ? <Alert tone="error" title="Not saved" message={problemMessage(save.error)} /> : null}
      {save.isSuccess && !save.isPending ? <Alert tone="success" title="Availability saved" message="Your supervisor sees it when they plan." /> : null}
      <Button title={save.isPending ? "Saving…" : "Save availability"} disabled={save.isPending || !rows.length} onPress={send} />
    </HrScreen>
  );
}

const styles = StyleSheet.create({
  day: { gap: space[2], paddingVertical: space[3], borderBottomWidth: 1, borderBottomColor: colors.line },
  name: { fontFamily: fonts.bold },
  hours: { flexDirection: "row", gap: space[3] },
  flex: { flex: 1 },
});
