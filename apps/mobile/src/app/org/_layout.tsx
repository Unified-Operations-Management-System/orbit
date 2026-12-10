import { Redirect, Stack } from "expo-router";
import { useRole } from "@/lib/role";

// Organization settings belong to admins (owner, supervisor or HR admin); everyone
// else goes home. Each screen gates itself by the roles matrix.
export default function OrgLayout() {
  const { role } = useRole();
  if (role !== "owner" && role !== "supervisor" && role !== "hr-admin") return <Redirect href="/" />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
