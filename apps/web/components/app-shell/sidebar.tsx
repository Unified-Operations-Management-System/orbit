"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { OrbitMark } from "@/components/orbit-mark";
import { AreaIcon } from "@/components/ui";
import { useCan } from "@/lib/permissions";
import { roleLabels, useRole } from "@/lib/role";
import { navItems, type NavItem } from "./nav-items";

// One link, hidden when the editable matrix denies its action (useCan is false
// while the matrix loads, so actions never flash for the wrong role).
function NavItemLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const allowed = useCan(item.action);
  if (!allowed) return null;
  const { href, label, area } = item;
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`mx-2.5 flex items-center gap-3 px-3 py-2.5 text-[15px] ${
        active ? "bg-paper font-bold text-ink" : "font-medium hover:bg-paper/10"
      }`}
    >
      {area ? (
        <AreaIcon area={area} size={14} onDark={!active} />
      ) : (
        <span aria-hidden className={`size-3.5 ${active ? "bg-ink" : "bg-paper"}`} />
      )}
      {label}
    </Link>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { role, signOut } = useRole();
  const items = navItems.filter((i) => role && i.roles.includes(role));

  return (
    <aside className="flex w-56 shrink-0 flex-col overflow-y-auto bg-ink py-5 text-paper">
      <div className="flex items-center gap-2.5 px-5 pb-6">
        <OrbitMark onDark />
        <span className="text-xl font-bold">orbit</span>
      </div>
      <nav className="flex flex-col gap-0.5">
        {items.map((item) => (
          <NavItemLink key={item.href} item={item} pathname={pathname} />
        ))}
      </nav>
      <div className="mt-auto px-5 pt-6 text-sm">
        <div className="text-muted-ink">Signed in as</div>
        <div className="font-bold">{role ? roleLabels[role] : ""}</div>
        <button
          onClick={() => {
            signOut();
            router.replace("/sign-in");
          }}
          className="mt-2 text-muted-ink underline hover:text-paper"
        >
          Sign out
        </button>
      </div>
    </aside>
  );
}
