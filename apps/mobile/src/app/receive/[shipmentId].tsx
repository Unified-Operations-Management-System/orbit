import { router, useLocalSearchParams } from "expo-router";
import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Alert, Button, Card, Checkbox, Input, PageHeader, T } from "@/components/ui";
import {
  isDiscrepancy,
  useReceivingShipments,
  useRecordReceipt,
  type GoodsReceipt,
  type NewReceiptLine,
  type ReceivableLine,
  type ReceivableShipment,
} from "@/features/cost/receiving";
import { problemMessage } from "@/lib/problem";
import { colors, fonts, minTouch, space } from "@/theme";

// W-CA-M2 (enter quantities) and W-CA-M3 (confirmation) for UC-CA-13 Record Goods Receipt.
// The screen checks RULE-CA-14 and RULE-CA-16 as the supervisor types so problems show on
// the right line; the API applies the same rules and has the final say.

type Entry = { received: string; damaged: string; rejected: string; reason: string; note: string; returned: boolean; overageOk: boolean };
const blank: Entry = { received: "", damaged: "", rejected: "", reason: "", note: "", returned: false, overageOk: false };
const num = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : null);

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// The root Stack hides headers, so each screen draws its own back link and title.
function Screen({ eyebrow, title, back, children }: { eyebrow: string; title: string; back: { label: string; onPress: () => void }; children: ReactNode }) {
  return (
    <SafeAreaView edges={["top"]} style={styles.flex}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          <Pressable role="button" onPress={back.onPress} style={styles.back}>
            <T style={styles.backLabel}>← {back.label}</T>
          </Pressable>
          <PageHeader eyebrow={eyebrow} title={title} />
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const toList = { label: "Shipments", onPress: () => router.back() };

// What was recorded, line by line, from the API's receipt.
function ReceiptLines({ shipment, receipt }: { shipment: ReceivableShipment; receipt: GoodsReceipt }) {
  return receipt.lines.map((r) => {
    const line = shipment.lines.find((l) => l.id === r.shipmentLineId);
    return (
      <Card key={r.shipmentLineId}>
        <T variant="h2">{line?.itemName ?? r.shipmentLineId}</T>
        <T style={styles.muted}>
          {r.received} of {line?.quantityShipped ?? "?"} received · {r.damaged} damaged · {r.rejected} rejected · {r.received - r.damaged - r.rejected} usable
        </T>
        {r.reason ? <T style={styles.small}>{r.reason}</T> : null}
      </Card>
    );
  });
}

export default function ReceiveShipmentScreen() {
  const { shipmentId } = useLocalSearchParams<{ shipmentId: string }>();
  const list = useReceivingShipments();
  const record = useRecordReceipt();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [attempted, setAttempted] = useState(false);

  if (list.isPending) {
    return (
      <Screen eyebrow="Receive shipment" title="Loading…" back={toList}>
        <T style={styles.muted}>Loading the shipment…</T>
      </Screen>
    );
  }
  if (list.isError) {
    return (
      <Screen eyebrow="Receive shipment" title="Couldn't load" back={toList}>
        <Alert tone="error" title="Couldn't load the shipment" message={problemMessage(list.error)} />
        <Button variant="secondary" title="Retry" onPress={() => list.refetch()} />
      </Screen>
    );
  }

  const shipment = list.data.find((s) => s.id === shipmentId);
  if (!shipment) {
    return (
      <Screen eyebrow="Receive shipment" title="Not found" back={toList}>
        <T>That shipment doesn&apos;t exist.</T>
      </Screen>
    );
  }

  // W-CA-M3: the API recorded the receipt. Show what it stored, including its discrepancy.
  const saved = record.data;
  if (saved?.receipt) {
    const returned = saved.receipt.lines.filter((r) => r.reason?.includes("Returned to supplier"));
    return (
      <Screen eyebrow="Receive shipment" title="Receipt recorded" back={toList}>
        <Alert
          tone="success"
          title={`${saved.reference} received`}
          message={`Recorded by ${saved.receipt.receivedBy} at ${when(saved.receipt.receivedAt)}. Landed cost per usable unit is recalculated from this receipt.`}
        />
        <ReceiptLines shipment={saved} receipt={saved.receipt} />
        {saved.receipt.discrepancy ? <Alert tone="warning" title="Discrepancy" message={saved.receipt.discrepancy} /> : null}
        {returned.length > 0 && (
          <Alert tone="warning" title="Returned to supplier" message="The bookkeeper will request a supplier credit for the returned goods." />
        )}
        <Button variant="secondary" title="Back to shipments" onPress={() => router.back()} />
      </Screen>
    );
  }

  // Extension 8b: someone already received it. Show it read-only.
  if (shipment.receipt) {
    return (
      <Screen eyebrow="Receive shipment" title={shipment.reference} back={toList}>
        <Alert
          tone="success"
          title="Already received"
          message={`Received by ${shipment.receipt.receivedBy} on ${when(shipment.receipt.receivedAt)}. Only a correction note can be added.`}
        />
        <ReceiptLines shipment={shipment} receipt={shipment.receipt} />
        {shipment.receipt.discrepancy ? <Alert tone="warning" title="Discrepancy" message={shipment.receipt.discrepancy} /> : null}
      </Screen>
    );
  }

  const entry = (id: string) => entries[id] ?? blank;
  const update = (id: string, patch: Partial<Entry>) => setEntries({ ...entries, [id]: { ...entry(id), ...patch } });

  function problems(line: ReceivableLine): string[] {
    const e = entry(line.id);
    const received = num(e.received);
    const damaged = num(e.damaged || "0");
    const rejected = num(e.rejected || "0");
    const found: string[] = [];
    if (received === null) return ["Enter how many arrived."];
    if (damaged === null || rejected === null) found.push("Damaged and rejected must be whole numbers.");
    else if (damaged + rejected > received) found.push("Damaged plus rejected can't be more than received (RULE-CA-14).");
    if ((damaged || rejected) && !e.reason.trim()) found.push("Say why goods were damaged or rejected.");
    if (received > line.quantityShipped && !e.overageOk) found.push("Confirm the overage.");
    if (isDiscrepancy(received, line.quantityShipped) && !e.note.trim()) found.push("Add a note explaining the difference.");
    return found;
  }

  const allProblems = shipment.lines.flatMap((l) => problems(l));

  function confirm() {
    setAttempted(true);
    if (allProblems.length > 0 || !shipment) return;
    const lines: NewReceiptLine[] = shipment.lines.map((l) => {
      const e = entry(l.id);
      const rejected = num(e.rejected || "0") ?? 0;
      return {
        shipmentLineId: l.id,
        received: num(e.received) ?? 0,
        damaged: num(e.damaged || "0") ?? 0,
        rejected,
        reason: e.reason.trim() || undefined,
        note: e.note.trim() || undefined,
        overageConfirmed: e.overageOk || undefined,
        returnedToSupplier: (rejected > 0 && e.returned) || undefined,
      };
    });
    record.mutate({ params: { path: { shipmentId: shipment.id } }, body: { lines } });
  }

  return (
    <Screen eyebrow={`${shipment.purchaseOrderNumber} · ${shipment.supplierName}`} title={shipment.reference} back={toList}>
      <Button
        variant="secondary"
        title="All received as shipped"
        onPress={() => setEntries(Object.fromEntries(shipment.lines.map((l) => [l.id, { ...entry(l.id), received: String(l.quantityShipped) }])))}
      />

      {shipment.lines.map((line) => {
        const e = entry(line.id);
        const received = num(e.received);
        const lineProblems = attempted ? problems(line) : [];
        const discrepancy = received !== null && isDiscrepancy(received, line.quantityShipped);
        const overage = received !== null && received > line.quantityShipped;
        return (
          <Card key={line.id} accent={lineProblems.length ? "red" : "ink"} style={styles.card}>
            <View>
              <T variant="h2">{line.itemName}</T>
              <T style={styles.muted}>
                {line.quantityShipped} shipped · {line.unit}
              </T>
            </View>

            <View style={styles.inputs}>
              <View style={styles.field}>
                <Input label="Received" keyboardType="number-pad" placeholder="0" value={e.received} onChangeText={(v) => update(line.id, { received: v })} />
              </View>
              <View style={styles.field}>
                <Input label="Damaged" keyboardType="number-pad" placeholder="0" value={e.damaged} onChangeText={(v) => update(line.id, { damaged: v })} />
              </View>
              <View style={styles.field}>
                <Input label="Rejected" keyboardType="number-pad" placeholder="0" value={e.rejected} onChangeText={(v) => update(line.id, { rejected: v })} />
              </View>
            </View>

            {num(e.damaged || "0") || num(e.rejected || "0") ? (
              <>
                <Input label="Reason" placeholder="e.g. torn bags, leaking" value={e.reason} onChangeText={(v) => update(line.id, { reason: v })} />
                {num(e.rejected || "0") ? (
                  <Checkbox label="Returned to supplier" checked={e.returned} onChange={(v) => update(line.id, { returned: v })} />
                ) : null}
              </>
            ) : null}

            {discrepancy && (
              <>
                <Alert
                  tone="warning"
                  title="More than 2% off"
                  message={`${received} vs ${line.quantityShipped} shipped, so the bookkeeper will be notified.`}
                />
                <Input label="What happened? (required)" value={e.note} onChangeText={(v) => update(line.id, { note: v })} />
              </>
            )}
            {overage && (
              <Checkbox label="More arrived than shipped. Confirm overage" checked={e.overageOk} onChange={(v) => update(line.id, { overageOk: v })} />
            )}
            {lineProblems.map((p) => (
              <T key={p} style={styles.error}>
                {p}
              </T>
            ))}
          </Card>
        );
      })}

      {record.error ? <Alert tone="error" title="Receipt not recorded" message={problemMessage(record.error)} /> : null}
      <Button large title={record.isPending ? "Recording…" : "Confirm receipt"} disabled={record.isPending} onPress={confirm} />
      <T style={styles.small}>Scanning item labels arrives with Inventory (extension point &quot;identify items&quot;).</T>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { padding: space[6], gap: space[3] },
  back: { minHeight: minTouch, justifyContent: "center", alignSelf: "flex-start" },
  backLabel: { fontFamily: fonts.bold, color: colors.muted },
  card: { gap: space[3] },
  muted: { color: colors.muted },
  small: { color: colors.muted, fontSize: 13 },
  inputs: { flexDirection: "row", gap: space[2] },
  field: { flex: 1 },
  error: { color: colors.red },
});
