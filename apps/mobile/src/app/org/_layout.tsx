import { Redirect, Stack } from "expo-router";
import { useRole } from "@/lib/role";

// Organization settings belong to admins (owner or supervisor); everyone else goes home.
// The member, role, policy, device and audit screens live in this stack.
export default function OrgLayout() {
  const { role } = useRole();
  if (role !== "owner" && role !== "supervisor") return <Redirect href="/" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
