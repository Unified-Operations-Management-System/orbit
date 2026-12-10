"use client";

import { useState } from "react";
import { DashboardPage, PageHeader, Tabs } from "@/components/ui";
import { useRole } from "@/lib/role";
import { useCan } from "@/lib/permissions";
import { MembersView } from "./members-view";
import { PolicyView } from "./policy-view";
import { RolesMatrix } from "./roles-matrix";
import { DevicesView } from "./devices-view";
import { AuditView } from "./audit-view";

export function OrganizationView() {
  const { role } = useRole();
  const canEditPolicy = useCan("company.edit");
  const [tab, setTab] = useState("members");
  const tabs = [
    { id: "members", label: "Members" },
    { id: "roles", label: "Roles and permissions" },
    // Kiosk devices are the owner's alone; the API refuses everyone else (UX only).
    ...(role === "owner" ? [{ id: "devices", label: "Devices" }] : []),
    // Audit history: the owner and HR administrators (BR-OAM-R10).
    ...(role === "owner" || role === "hr-admin" ? [{ id: "audit", label: "Audit history" }] : []),
    // The sign-in policy is the owner's alone; the API refuses everyone else (UX only).
    ...(canEditPolicy ? [{ id: "sign-in", label: "Sign-in" }] : []),
  ];

  return (
    <DashboardPage
      fill
      header={
        <>
          <PageHeader eyebrow="Organization" title="Members and access" />
          <div className="mb-6">
            <Tabs tabs={tabs} value={tab} onChange={setTab} />
          </div>
        </>
      }
    >
      {tab === "members" ? <MembersView /> : null}
      {tab === "roles" ? <RolesMatrix /> : null}
      {tab === "devices" ? <DevicesView /> : null}
      {tab === "audit" ? <AuditView /> : null}
      {tab === "sign-in" ? <PolicyView /> : null}
    </DashboardPage>
  );
}
