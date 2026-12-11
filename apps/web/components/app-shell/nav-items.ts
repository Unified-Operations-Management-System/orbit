import type { Area } from "@orbit/design-tokens";
import type { PermissionAction } from "@orbit/api-client";
import type { Role } from "@/lib/role";

// Sidebar navigation, one entry per functional area. `roles` controls who sees it
// (mock roles for the Inception prototype); `action` additionally asks the
// editable permissions matrix (useCan) whether the signed-in role may open it.
export type NavItem = { href: string; label: string; area?: Area; roles: Role[]; action?: PermissionAction };

const all: Role[] = ["owner", "supervisor", "employee", "hr-admin"];

export const navItems: NavItem[] = [
  { href: "/", label: "Home", roles: all },
  { href: "/settings/organization", label: "Organization", area: "organization", roles: ["owner", "hr-admin"], action: "members.manage" },
  { href: "/hr", label: "HR", area: "hr", roles: all },
  { href: "/production", label: "Process", area: "production", roles: ["owner", "supervisor"] },
  { href: "/production/simulation", label: "Simulation", area: "production", roles: ["owner"] },
  { href: "/inventory", label: "Inventory", area: "inventory", roles: ["owner", "supervisor"] },
  { href: "/analytics", label: "Cost", area: "analytics", roles: ["owner"], action: "costs.view" },
];
