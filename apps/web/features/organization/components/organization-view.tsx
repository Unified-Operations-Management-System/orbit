"use client";

import { useState } from "react";
import { DashboardPage, PageHeader, Tabs } from "@/components/ui";
import { useCan } from "@/lib/permissions";
import { MembersView } from "./members-view";
import { PolicyView } from "./policy-view";
import { RolesMatrix } from "./roles-matrix";
import { DevicesView } from "./devices-view";
import { AuditView } from "./audit-view";
import { CompanyView } from "./company-view";

export function OrganizationView() {
  const canEditPolicy = useCan("company.edit");
  const [tab, setTab] = useState("members");
  const tabs = [
    { id: "members", label: "Members" },
    { id: "roles", label: "Roles and permissions" },
    { id: "devices", label: "Devices" },
    { id: "audit", label: "Audit history" },
    { id: "company", label: "Company" },
    // The sign-in policy is the owner's alone; the API refuses everyone else (UX only).
    ...(canEditPolicy ? [{ id: "sign-in", label: "Sign-in" }] : []),
  ];

  return (
    <DashboardPage
      fill={tab !== "company"}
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
      {tab === "company" ? <CompanyView /> : null}
      {tab === "sign-in" ? <PolicyView /> : null}
    </DashboardPage>
  );
}
