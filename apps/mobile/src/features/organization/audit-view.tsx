import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useRole } from "@/lib/role";
import { Alert, Button, EmptyState, SearchInput, Select, Skeleton, T, Timeline } from "@/components/ui";
import { colors, space, type Status } from "@/theme";
import {
  auditActionLabels,
  formatDateTime,
  problemMessage,
  useAudit,
  type AuditAction,
  type AuditEntry,
} from "./api";

const statusFor = (action: AuditAction): Status | undefined => {
  if (action === "member.deactivated" || action === "device.revoked" || action === "kiosk.device_revoked" || action === "badge.revoked") return "stalled";
  if (action === "member.invited" || action === "device.registered" || action === "kiosk.device_registered" || action === "badge.issued") return "onTrack";
  return undefined;
};

/**
 * The audit history (BR-OAM-R10): changes to membership, roles and permissions,
 * newest first. Filtering happens here; the API returns the latest 500 entries.
 * Owner and HR administrators only, so other roles get an explanation.
 */
export function AuditView() {
  const { role } = useRole();
  const audit = useAudit();

  const [query, setQuery] = useState("");
  const [action, setAction] = useState("all");

  const filtered = useMemo(
    () =>
      (audit.data ?? []).filter((e) => {
        if (query && !`${e.summary} ${e.actor ?? ""}`.toLowerCase().includes(query.toLowerCase())) return false;
        if (action !== "all" && e.action !== action) return false;
        return true;
      }),
    [audit.data, query, action],
  );

  if (role !== "owner") {
    return (
      <EmptyState area="organization" title="Owners and HR admins only" body="The audit history is only visible to the owner and HR administrators." />
    );
  }

  return (
    <View style={styles.stack}>
      <View style={styles.filters}>
        <View style={styles.grow}>
          <SearchInput value={query} onChangeText={setQuery} placeholder="Search activity" />
        </View>
        <View style={styles.filterSelect}>
          <Select
            label="Action"
            value={action}
            onChange={setAction}
            options={[
              { value: "all", label: "All actions" },
              ...Object.entries(auditActionLabels).map(([value, label]) => ({ value, label })),
            ]}
          />
        </View>
      </View>

      {audit.isPending ? (
        <View style={styles.stack}>
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} height={44} />
          ))}
        </View>
      ) : audit.isError ? (
        <>
          <Alert tone="error" title="Couldn't load the audit history" message={problemMessage(audit.error)} />
          <Button variant="secondary" title="Retry" onPress={() => void audit.refetch()} />
        </>
      ) : (
        <>
          <T style={styles.muted}>
            Showing {filtered.length} of {(audit.data ?? []).length} entries
          </T>
          {filtered.length === 0 ? (
            <EmptyState area="organization" title="No matching activity" body="Try a different search or filter." />
          ) : (
            <Timeline items={filtered.map(toItem)} />
          )}
        </>
      )}
    </View>
  );
}

function toItem(e: AuditEntry) {
  return {
    id: e.id,
    title: e.summary,
    meta: `${formatDateTime.format(new Date(e.at))} · ${e.actor ?? "System"} · ${auditActionLabels[e.action]}`,
    status: statusFor(e.action),
  };
}

const styles = StyleSheet.create({
  stack: { gap: space[4] },
  filters: { flexDirection: "row", gap: space[3], alignItems: "flex-start" },
  grow: { flex: 1, minWidth: 0 },
  filterSelect: { width: 240 },
  muted: { color: colors.muted },
  skeleton: { marginBottom: space[2] },
});
