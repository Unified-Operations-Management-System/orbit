import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useRole } from "@/lib/role";
import { Alert, Button, Card, Skeleton, T } from "@/components/ui";
import { colors, fonts, minTouch, space } from "@/theme";
import {
  memberRoles,
  permissionLabels,
  problemMessage,
  usePermissions,
  useSavePermissions,
  type MemberRole,
  type PermissionRow,
} from "./api";
import { TwoPane, useIsWide } from "./shell";

type Cell = { allowed: boolean; locked: boolean };

/** One matrix cell: a filled dot when allowed, a dash when not; toggled by the owner. */
function MatrixCell({ cell, label, role, onToggle }: { cell: Cell; label: string; role: MemberRole; onToggle?: () => void }) {
  const mark = (
    <T style={cell.allowed ? styles.allowed : styles.denied}>{cell.allowed ? "●" : "—"}</T>
  );
  if (!onToggle) {
    return (
      <View style={styles.cell} accessibilityLabel={`${role}: ${label}: ${cell.allowed ? "Allowed" : "Not allowed"}`}>
        {mark}
      </View>
    );
  }
  return (
    <Pressable
      role="switch"
      accessibilityState={{ checked: cell.allowed }}
      accessibilityLabel={`${role}: ${label}`}
      onPress={onToggle}
      style={styles.cell}
    >
      {mark}
    </Pressable>
  );
}

/**
 * The roles matrix lives in the API, which also enforces it: editing a row
 * changes who may do that action. Only the owner edits; the owner-locked rows
 * always keep the owner (BR-OAM-R03).
 */
export function RolesView() {
  const { role } = useRole();
  const isWide = useIsWide();
  const permissions = usePermissions();
  const save = useSavePermissions();
  const canEdit = role === "owner";

  const [draft, setDraft] = useState<PermissionRow[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = draft ?? permissions.data?.rows;

  const toggle = (action: PermissionRow["action"], r: MemberRole) => {
    setNotice(null);
    setError(null);
    setDraft((rows ?? []).map((p) =>
      p.action !== action
        ? p
        : { ...p, allowed: p.allowed.includes(r) ? p.allowed.filter((x) => x !== r) : [...p.allowed, r] },
    ));
  };

  const saveMatrix = async () => {
    if (!draft) return;
    setError(null);
    try {
      await save.mutateAsync({ body: { rows: draft.map(({ action, allowed }) => ({ action, allowed })) } });
      setDraft(null);
      setNotice("Permissions saved.");
    } catch (e) {
      setError(`Couldn't save: ${problemMessage(e)}`);
    }
  };

  const controls = canEdit && draft ? (
    <View style={styles.controls}>
      {error ? <Alert tone="error" title="Not saved" message={error} /> : null}
      {notice ? <Alert tone="success" title={notice} message="" /> : null}
      <View style={styles.buttonRow}>
        <Button variant="ghost" title="Discard" onPress={() => setDraft(null)} />
        <Button title="Save changes" disabled={save.isPending} onPress={() => void saveMatrix()} />
      </View>
    </View>
  ) : null;

  const matrix =
    permissions.isPending ? (
      <View style={styles.stack}>
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} height={40} />
        ))}
      </View>
    ) : permissions.isError ? (
      <>
        <Alert tone="error" title="Couldn't load permissions" message={problemMessage(permissions.error)} />
        <Button variant="secondary" title="Retry" onPress={() => void permissions.refetch()} />
      </>
    ) : (
      <View>
        <View style={[styles.headRow, styles.ruleTop]}>
          <View style={styles.actionCol} />
          {memberRoles.map((r) => (
            <T key={r} variant="label" style={styles.roleHead}>
              {r}
            </T>
          ))}
        </View>
        {(rows ?? []).map((p) => (
          <View key={p.action} style={styles.headRow}>
            <View style={styles.actionCol}>
              <T>{permissionLabels[p.action]}</T>
            </View>
            {memberRoles.map((r) => (
              <MatrixCell
                key={r}
                cell={{ allowed: p.allowed.includes(r), locked: r === "Owner" && !!p.ownerLocked }}
                label={permissionLabels[p.action]}
                role={r}
                onToggle={canEdit && !(r === "Owner" && p.ownerLocked) ? () => toggle(p.action, r) : undefined}
              />
            ))}
          </View>
        ))}
      </View>
    );

  const info = (
    <Card accent="red" style={styles.stack}>
      <T variant="h2">Who may do what</T>
      <T style={styles.muted}>
        The matrix lives in the API, which also enforces it: editing a row changes who may perform that action.
      </T>
      {canEdit ? (
        draft ? (
          <T style={styles.muted}>You have unsaved changes.</T>
        ) : (
          <T style={styles.muted}>Tap a cell to change it, then save.</T>
        )
      ) : (
        <T style={styles.muted}>Only the owner can change permissions.</T>
      )}
      {controls}
    </Card>
  );

  // Wide: matrix left, notes and controls right. Phone: the card follows the matrix.
  return (
    <>
      <TwoPane wide={isWide} left={matrix} right={isWide ? info : undefined} leftFlex={2} />
      {!isWide ? info : null}
    </>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space[3] },
  ruleTop: { borderTopWidth: 2, borderTopColor: colors.ink },
  headRow: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.line },
  actionCol: { flex: 1, minWidth: 0, paddingVertical: space[3], paddingRight: space[3] },
  roleHead: { width: 80, textAlign: "center", paddingVertical: space[3] },
  cell: { width: 80, height: minTouch, alignItems: "center", justifyContent: "center" },
  allowed: { color: colors.blue, fontFamily: fonts.bold, fontSize: 18 },
  denied: { color: colors.muted },
  controls: { gap: space[3] },
  buttonRow: { flexDirection: "row", justifyContent: "flex-end", gap: space[2] },
  skeleton: { marginBottom: space[2] },
  muted: { color: colors.muted },
});
