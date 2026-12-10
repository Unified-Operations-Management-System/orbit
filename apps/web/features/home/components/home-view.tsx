"use client";

import { useState } from "react";
import { Button, DashboardPage, PageHeader, Panel, StatCard, StatusPill } from "@/components/ui";
import { roleLabels, useRole } from "@/lib/role";
import { myTasks, processRuns, statsByRole } from "../mock-data";

export function HomeView() {
  const { role } = useRole();
  const [clockedIn, setClockedIn] = useState(false);
  if (!role) return null;

  // HR admins get the personal home (own shift, clock-in) rather than floor runs:
  // their matrix grants timecards.approve, not production.
  const personal = role === "employee" || role === "hr-admin";
  const list = personal ? myTasks : processRuns;
  const today = new Date().toLocaleDateString("en-CA", { weekday: "long" });

  return (
    <DashboardPage fill header={<PageHeader eyebrow={`${today} · Shift A`} title={`Good morning, ${roleLabels[role]}.`} />}>
      <div className="grid shrink-0 grid-cols-1 gap-3.5 sm:grid-cols-3">
        {statsByRole[role].map((s) => (
          <StatCard key={s.label} {...s} />
        ))}
      </div>
      <Panel title={personal ? "My tasks" : "Production runs"} className="flex-1">
        <div className="border border-line">
          {list.map((r, i) => (
            <div key={r.name} className={`flex items-center justify-between px-4 py-3 ${i ? "border-t border-line" : ""}`}>
              <span>{r.name}</span>
              <StatusPill status={r.status} />
            </div>
          ))}
        </div>
      </Panel>
      {role !== "owner" ? (
        <div className="flex shrink-0 items-center gap-4">
          <Button onClick={() => setClockedIn((v) => !v)}>{clockedIn ? "Clock out" : "Clock in →"}</Button>
          {clockedIn ? <span className="text-muted">Clocked in at 7:02 AM</span> : null}
        </div>
      ) : null}
    </DashboardPage>
  );
}
