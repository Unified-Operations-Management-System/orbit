import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useRole } from "@/lib/role";
import {
  Alert,
  Avatar,
  Button,
  Card,
  EmptyState,
  Input,
  SearchInput,
  Select,
  Shape,
  Sheet,
  Skeleton,
  T,
} from "@/components/ui";
import { colors, fonts, minTouch, space, type ColorToken } from "@/theme";
import {
  formatDate,
  memberRoles,
  problemMessage,
  roleToMemberRole,
  useApproveMember,
  useChangeMemberRole,
  useDeactivateMember,
  useInviteMember,
  useMembers,
  usePermissions,
  useResendInvite,
  useRevokeInvite,
  type Member,
  type MemberRole,
  type MemberStatus,
  type PermissionAction,
} from "./api";
import { TwoPane, useIsWide } from "./shell";

// Status shapes carry meaning, never colour alone (design rule 5):
// Active = blue circle, Pending = yellow triangle, ended = muted square.
const statusStyles: Record<
  MemberStatus,
  { shape: "circle" | "triangle" | "square"; color: ColorToken; text: ColorToken; strike?: boolean }
> = {
  Active: { shape: "circle", color: "blue", text: "blue" },
  Pending: { shape: "triangle", color: "yellow", text: "ink" },
  Deactivated: { shape: "square", color: "muted", text: "muted", strike: true },
  Revoked: { shape: "square", color: "muted", text: "muted", strike: true },
};

function StatusTag({ status }: { status: MemberStatus }) {
  const s = statusStyles[status];
  return (
    <View style={styles.tag}>
      <Shape shape={s.shape} color={colors[s.color]} size={10} />
      <T style={{ color: colors[s.text], fontFamily: fonts.bold, textDecorationLine: s.strike ? "line-through" : undefined }}>
        {status}
      </T>
    </View>
  );
}

// The roles a new or changed member can take; nobody can be made Owner.
const assignableRoles = memberRoles.filter((r) => r !== "Owner");

/** Members the caller may see (BR-OAM-R09), with invite, approve, deactivate, role and invite actions. */
export function MembersView() {
  const { role } = useRole();
  const isWide = useIsWide();
  const members = useMembers();
  const permissions = usePermissions();

  const invite = useInviteMember();
  const approve = useApproveMember();
  const deactivate = useDeactivateMember();
  const changeRole = useChangeMemberRole();
  const resend = useResendInvite();
  const revoke = useRevokeInvite();

  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [roleTarget, setRoleTarget] = useState<Member | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Member | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Member | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Who may do what comes from the editable roles matrix; until it loads, fall
  // back to the defaults in services/api/internal/oam/domain/permissions.go.
  const caller = role ? roleToMemberRole[role] : undefined;
  const allowed = (action: PermissionAction): boolean => {
    if (!caller) return false;
    return permissions.data?.rows.find((r) => r.action === action)?.allowed.includes(caller) ?? role === "owner";
  };
  const canManage = allowed("members.manage"); // invite, approve, deactivate, resend, revoke
  const canAssign = allowed("roles.assign");
  const busy =
    invite.isPending || approve.isPending || deactivate.isPending || changeRole.isPending || resend.isPending || revoke.isPending;

  /** Runs a mutation, mapping a failure to an Alert (problem detail) and a success to a notice. */
  const run = async (title: string, fn: () => Promise<Member>, done: (m: Member) => string) => {
    setError(null);
    try {
      const updated = await fn();
      setNotice(done(updated));
    } catch (e) {
      setError(`${title}: ${problemMessage(e)}`);
    }
  };

  const filtered = (members.data ?? []).filter((m) =>
    search.trim() === "" ? true : `${m.name} ${m.email}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const selected = filtered.find((m) => m.id === selectedId) ?? null;

  const actionsFor = (m: Member): ReactNode[] => {
    if (!canManage) return [];
    const buttons: ReactNode[] = [];
    if (m.status === "Pending") {
      buttons.push(
        <Button
          key="approve"
          variant="secondary"
          title="Approve"
          disabled={busy}
          onPress={() =>
            void run(`Couldn't approve ${m.name}`, () => approve.mutateAsync({ params: { path: { memberId: m.id } } }), (d) => `${d.name} is now active.`)
          }
        />,
        <Button
          key="resend"
          variant="ghost"
          title="Resend invite"
          disabled={busy}
          onPress={() =>
            void run(`Couldn't resend to ${m.name}`, () => resend.mutateAsync({ params: { path: { memberId: m.id } } }), (d) => `Invitation re-sent to ${d.email}.`)
          }
        />,
        <Button key="revoke" variant="ghost" title="Revoke" disabled={busy} onPress={() => setRevokeTarget(m)} />,
      );
    }
    if (m.status === "Active" && m.role !== "Owner") {
      if (canAssign) {
        buttons.push(<Button key="role" variant="ghost" title="Change role" disabled={busy} onPress={() => setRoleTarget(m)} />);
      }
      buttons.push(<Button key="deactivate" variant="ghost" title="Deactivate" disabled={busy} onPress={() => setDeactivateTarget(m)} />);
    }
    return buttons;
  };

  const confirmRevoke = async (m: Member) => {
    setRevokeTarget(null);
    await run(`Couldn't revoke ${m.name}'s invitation`, () => revoke.mutateAsync({ params: { path: { memberId: m.id } } }), (d) => `${d.name}'s invitation was revoked.`);
  };

  const detail = selected ? (
    <Card accent="red" style={styles.detail}>
      <View style={styles.detailHead}>
        <Avatar name={selected.name} size={44} />
        <View style={styles.grow}>
          <T style={styles.name}>{selected.name}</T>
          <T style={styles.muted}>{selected.email}</T>
        </View>
        <StatusTag status={selected.status} />
      </View>
      <DetailRow label="Role" value={selected.role} />
      <DetailRow label="Invited" value={formatDate.format(new Date(selected.invitedAt))} />
      {selected.status === "Pending" ? <DetailRow label="Invite expires" value={formatDate.format(new Date(selected.expiresAt))} /> : null}
      {actionsFor(selected).length > 0 ? <View style={styles.actions}>{actionsFor(selected)}</View> : null}
    </Card>
  ) : (
    <Card accent="red" style={styles.detail}>
      <T style={styles.muted}>Select a member to see their details.</T>
    </Card>
  );

  return (
    <View style={styles.flex}>
      <View style={styles.toolbar}>
        <View style={styles.grow}>
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search members" />
        </View>
        {canManage ? <Button title="Invite member" disabled={busy} onPress={() => setInviting(true)} /> : null}
      </View>

      {members.isPending ? (
        <View style={styles.list}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} height={48} />
          ))}
        </View>
      ) : members.isError ? (
        <>
          <Alert tone="error" title="Couldn't load members" message={problemMessage(members.error)} />
          <Button variant="secondary" title="Retry" onPress={() => void members.refetch()} />
        </>
      ) : (
        <>
          {error ? <Alert tone="error" title="Not saved" message={error} /> : null}
          {notice ? <Alert tone="success" title={notice} message="" /> : null}
          {filtered.length === 0 ? (
            <EmptyState
              area="organization"
              title={search ? "No matching members" : "No members yet"}
              body={search ? "Try a different search." : "Invite a member to get started."}
            />
          ) : null}
          <TwoPane
            wide={isWide}
            left={
              <View style={styles.list}>
                {filtered.map((m) => (
                  <MemberRow
                    key={m.id}
                    member={m}
                    wide={isWide}
                    highlighted={isWide ? m.id === selectedId : m.id === expandedId}
                    onPress={() => {
                      setError(null);
                      if (isWide) setSelectedId(m.id);
                      else setExpandedId((id) => (id === m.id ? null : m.id));
                    }}
                    right={
                      isWide || m.id !== expandedId ? (
                        <StatusTag status={m.status} />
                      ) : (
                        <View style={styles.rowActions}>{actionsFor(m)}</View>
                      )
                    }
                  />
                ))}
              </View>
            }
            right={isWide ? detail : undefined}
          />
        </>
      )}

      <InviteSheet
        visible={inviting}
        onClose={() => setInviting(false)}
        onSent={(email) => {
          setInviting(false);
          setNotice(`Invitation sent to ${email}.`);
        }}
        onError={setError}
      />
      {roleTarget ? (
        <ChangeRoleSheet
          key={roleTarget.id}
          member={roleTarget}
          onClose={() => setRoleTarget(null)}
          onSave={async (newRole) => {
            const target = roleTarget;
            setRoleTarget(null);
            await run(
              `Couldn't change ${target.name}'s role`,
              () => changeRole.mutateAsync({ params: { path: { memberId: target.id } }, body: { role: newRole } }),
              (d) => `${d.name} is now ${d.role}.`,
            );
          }}
        />
      ) : null}
      {deactivateTarget ? (
        <DeactivateSheet
          key={deactivateTarget.id}
          member={deactivateTarget}
          onClose={() => setDeactivateTarget(null)}
          onConfirm={async () => {
            const target = deactivateTarget;
            setDeactivateTarget(null);
            await run(
              `Couldn't deactivate ${target.name}`,
              () => deactivate.mutateAsync({ params: { path: { memberId: target.id } } }),
              (d) => `${d.name} was deactivated.`,
            );
          }}
        />
      ) : null}
      {revokeTarget ? (
        <Sheet visible onClose={() => setRevokeTarget(null)} title={`Revoke ${revokeTarget.name}'s invitation?`}>
          <View style={styles.sheet}>
            <T style={styles.muted}>
              Their invite link stops working right away. The membership stays in the list, marked Revoked.
            </T>
            <View style={styles.sheetButtons}>
              <Button variant="ghost" title="Cancel" onPress={() => setRevokeTarget(null)} />
              <Button title="Revoke" disabled={busy} onPress={() => void confirmRevoke(revokeTarget)} />
            </View>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/** One member: name and email with the status shape; press selects (tablet) or expands actions (phone). */
function MemberRow({
  member,
  wide,
  highlighted,
  onPress,
  right,
}: {
  member: Member;
  wide: boolean;
  highlighted: boolean;
  onPress: () => void;
  right: ReactNode;
}) {
  return (
    <Pressable
      role="button"
      accessibilityLabel={`${member.name}, ${member.role}, ${member.status}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, (pressed || highlighted) && styles.rowActive]}
    >
      <View style={styles.grow}>
        <T style={styles.name}>{member.name}</T>
        <T style={styles.muted}>{member.email}</T>
        <T style={styles.muted}>{member.role}</T>
      </View>
      {right}
      {wide ? (
        <T style={styles.chevron} aria-hidden>
          ›
        </T>
      ) : null}
    </Pressable>
  );
}

/** Invite a member: name, email and role; the invitation expires after 7 days (UC-OAM-01). */
function InviteSheet({
  visible,
  onClose,
  onSent,
  onError,
}: {
  visible: boolean;
  onClose: () => void;
  onSent: (email: string) => void;
  onError: (message: string) => void;
}) {
  const invite = useInviteMember();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("Employee");
  const [error, setError] = useState<string | undefined>();

  const send = async () => {
    setError(undefined);
    try {
      const member = await invite.mutateAsync({ body: { name: name.trim(), email: email.trim(), role } });
      setName("");
      setEmail("");
      setRole("Employee");
      onSent(member.email);
    } catch (e) {
      const message = problemMessage(e);
      setError(message);
      onError(message);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="Invite member">
      <View style={styles.sheet}>
        <Input label="Name" value={name} onChangeText={setName} placeholder="Casey Brown" />
        <Input
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="casey@example.com"
          autoCapitalize="none"
          keyboardType="email-address"
          error={error}
        />
        <Select label="Role" value={role} onChange={(v) => setRole(v as MemberRole)} options={assignableRoles.map((r) => ({ value: r, label: r }))} />
        <View style={styles.sheetButtons}>
          <Button variant="ghost" title="Cancel" onPress={onClose} />
          <Button
            title="Send invite"
            disabled={invite.isPending || name.trim() === "" || email.trim() === ""}
            onPress={() => void send()}
          />
        </View>
      </View>
    </Sheet>
  );
}

/** Give a member a new role (UC-OAM-06); nobody can be made Owner. */
function ChangeRoleSheet({ member, onClose, onSave }: { member: Member; onClose: () => void; onSave: (role: MemberRole) => void }) {
  const [role, setRole] = useState<MemberRole>(member.role);
  return (
    <Sheet visible onClose={onClose} title="Change role">
      <View style={styles.sheet}>
        <T style={styles.name}>{member.name}</T>
        <T style={styles.muted}>{member.email}</T>
        <Select label="New role" value={role} onChange={(v) => setRole(v as MemberRole)} options={assignableRoles.map((r) => ({ value: r, label: r }))} />
        {role === "HR Admin" ? (
          <Alert tone="warning" title="HR admins can invite and deactivate members." message="They also approve invitations and manage badges." />
        ) : null}
        <View style={styles.sheetButtons}>
          <Button variant="ghost" title="Cancel" onPress={onClose} />
          <Button title="Save role" onPress={() => onSave(role)} />
        </View>
      </View>
    </Sheet>
  );
}

/** Ends a member's access right away; their past records are kept (UC-OAM-03). */
function DeactivateSheet({ member, onClose, onConfirm }: { member: Member; onClose: () => void; onConfirm: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet visible onClose={onClose} title={`Deactivate ${member.name}?`}>
      <View style={styles.sheet}>
        <T style={styles.muted}>They lose access right away, including on floor tablets. Their past records are kept.</T>
        <Input label="Reason (optional)" value={reason} onChangeText={setReason} placeholder="Left the company" />
        <View style={styles.sheetButtons}>
          <Button variant="ghost" title="Cancel" onPress={onClose} />
          <Button title="Deactivate" onPress={onConfirm} />
        </View>
      </View>
    </Sheet>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <T style={styles.muted}>{label}</T>
      <T style={{ fontFamily: fonts.bold }}>{value}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: space[3] },
  toolbar: { flexDirection: "row", gap: space[3], alignItems: "center" },
  grow: { flex: 1, minWidth: 0 },
  list: { gap: 0 },
  row: {
    minHeight: minTouch,
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    paddingVertical: space[2],
    paddingHorizontal: space[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  rowActive: { backgroundColor: colors.surface },
  tag: { flexDirection: "row", alignItems: "center", gap: space[1] },
  name: { fontFamily: fonts.medium },
  muted: { color: colors.muted },
  chevron: { color: colors.muted, fontFamily: fonts.bold },
  rowActions: { flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingVertical: space[2] },
  detail: { gap: space[3] },
  detailHead: { flexDirection: "row", alignItems: "center", gap: space[3] },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    minHeight: 36,
    alignItems: "center",
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingTop: space[2] },
  sheet: { gap: space[3] },
  sheetButtons: { flexDirection: "row", justifyContent: "flex-end", gap: space[2], marginTop: space[2] },
  skeleton: { marginBottom: space[2] },
});
