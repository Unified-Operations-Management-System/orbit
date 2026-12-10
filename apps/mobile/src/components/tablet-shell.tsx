import type { PermissionAction } from "@orbit/api-client";
import { router, usePathname, type Href } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { T } from "@/components/ui";
import { useIsTablet } from "@/lib/device";
import { canPerform, useCan, usePermissions } from "@/lib/permissions";
import { roleLabels, useRole } from "@/lib/role";
import { colors, fonts, minTouch, space } from "@/theme";

type NavItem = { label: string; href: Href; action?: PermissionAction };

const work: NavItem[] = [
  { label: "Home", href: "/" },
  { label: "My shift", href: "/shift" },
  { label: "Tasks", href: "/tasks" },
  { label: "Approvals", href: "/hr/approvals" },
  { label: "Time off", href: "/hr/time-off" },
  { label: "Receive", href: "/receive" },
];

const organization: NavItem[] = [
  { label: "Members", href: "/org/members", action: "members.manage" },
  { label: "Roles", href: "/org/roles", action: "roles.assign" },
  { label: "Sign-in policy", href: "/org/policy", action: "members.manage" },
  { label: "Devices", href: "/org/devices", action: "members.manage" },
  { label: "Audit", href: "/org/audit", action: "members.manage" },
];

function isActive(pathname: string, href: Href): boolean {
  const path = href as string;
  return path === "/" ? pathname === "/" : pathname.startsWith(path);
}

function NavLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const allowed = useCan(item.action);
  if (!allowed) return null;
  const active = isActive(pathname, item.href);
  return (
    <Pressable
      role="link"
      accessibilityState={{ selected: active }}
      onPress={() => router.replace(item.href)}
      style={({ pressed }) => [styles.link, pressed && { backgroundColor: colors.surface }]}
    >
      <View style={[styles.activeBar, active && { backgroundColor: colors.red }]} />
      <T style={[styles.linkLabel, active ? styles.linkActive : { color: colors.muted }]}>{item.label}</T>
    </Pressable>
  );
}

function Section({ title, items, pathname }: { title: string; items: NavItem[]; pathname: string }) {
  const { role } = useRole();
  const { matrix } = usePermissions();
  if (!items.some((item) => canPerform(matrix, role, item.action))) return null;
  return (
    <View style={styles.section}>
      <T variant="label" style={styles.sectionLabel}>
        {title}
      </T>
      {items.map((item) => (
        <NavLink key={item.label} item={item} pathname={pathname} />
      ))}
    </View>
  );
}

// Tablet chrome for admins: a fixed sidebar replaces the bottom tab bar, so tabs, HR,
// receive and org screens keep one nav across the whole app. Everyone else (phones,
// employees, sign-in, kiosk) renders the plain stack exactly as before.
export function TabletShell({ children }: { children: ReactNode }) {
  const isTablet = useIsTablet();
  const { role, signOut } = useRole();
  const pathname = usePathname();

  const admin = role === "owner" || role === "supervisor" || role === "hr-admin";
  const plain = !isTablet || !role || !admin || pathname === "/sign-in" || pathname.startsWith("/kiosk");
  if (plain) return <>{children}</>;

  return (
    <View style={styles.row}>
      <SafeAreaView edges={["top", "left", "bottom"]} style={styles.sidebar}>
        <View style={styles.brand}>
          <T style={styles.wordmark}>ORBIT</T>
          <T variant="label">Signed in as {roleLabels[role]}</T>
        </View>
        <ScrollView contentContainerStyle={styles.nav} showsVerticalScrollIndicator={false}>
          <Section title="Work" items={work} pathname={pathname} />
          <Section title="Organization" items={organization} pathname={pathname} />
        </ScrollView>
        <View style={styles.footer}>
          <NavLink item={{ label: "Kiosk mode", href: "/kiosk" }} pathname={pathname} />
          <Pressable
            role="button"
            onPress={() => {
              signOut();
              router.replace("/sign-in");
            }}
            style={({ pressed }) => [styles.link, pressed && { backgroundColor: colors.surface }]}
          >
            <View style={styles.activeBar} />
            <T style={[styles.linkLabel, { color: colors.muted }]}>Sign out</T>
          </Pressable>
        </View>
      </SafeAreaView>
      <View style={styles.pane}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row", backgroundColor: colors.paper },
  sidebar: { width: 260, borderRightWidth: 2, borderRightColor: colors.ink, backgroundColor: colors.paper, paddingTop: space[4] },
  brand: { paddingHorizontal: space[6], paddingBottom: space[6], gap: space[1] },
  wordmark: { fontFamily: fonts.extraBold, fontSize: 26, lineHeight: 30, letterSpacing: 2 },
  nav: { gap: space[6], paddingBottom: space[6] },
  section: { gap: 2 },
  sectionLabel: { paddingHorizontal: space[6], paddingBottom: space[2] },
  link: { minHeight: minTouch, flexDirection: "row", alignItems: "center" },
  activeBar: { width: 4, alignSelf: "stretch", marginRight: space[3] },
  linkLabel: { fontFamily: fonts.medium, fontSize: 15 },
  linkActive: { fontFamily: fonts.bold, color: colors.ink },
  footer: { borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: space[2] },
  pane: { flex: 1, minWidth: 0 },
});
