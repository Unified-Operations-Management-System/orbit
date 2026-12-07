"use client";

import { useState } from "react";
import { DashboardPage, PageHeader, Tabs } from "@/components/ui";
import { useRole } from "@/lib/role";
import { CorrectionsView } from "./corrections-view";
import { EmployeesView } from "./employees-view";
import { ScheduleView } from "./schedule-view";
import { AvailabilityView } from "./availability-view";
import { SwapsView } from "./swaps-view";
import { TimeOffView } from "./time-off-view";
import { TimecardView } from "./timecard-view";

const reviewerTabs = [
  { id: "schedule", label: "Schedule" },
  { id: "corrections", label: "Time corrections" },
  { id: "timeoff", label: "Time off" },
  { id: "swaps", label: "Shift swaps" },
  { id: "employees", label: "Employees" },
];
const employeeTabs = [
  { id: "timecard", label: "My timecard" },
  { id: "shifts", label: "My shifts" },
  { id: "corrections", label: "My requests" },
  { id: "timeoff", label: "Time off" },
  { id: "availability", label: "Availability" },
];

// HR Management on the web, matching the mobile app: employees see their own time here,
// supervisors and the owner build the schedule and review their team's time.
export function HrView() {
  const { role } = useRole();
  const canReview = role === "owner" || role === "supervisor";
  const tabs = canReview ? reviewerTabs : employeeTabs;
  const [tab, setTab] = useState(tabs[0].id);
  // Set when "n to review" on an employee opens the corrections tab for them.
  const [forEmployee, setForEmployee] = useState("");

  const reviewCorrections = (name: string) => {
    setForEmployee(name);
    setTab("corrections");
  };

  return (
    <DashboardPage
      fill
      header={
        <>
          <PageHeader eyebrow="HR Management" title="Time and attendance" />
          <div className="mb-6">
            <Tabs tabs={tabs} value={tab} onChange={setTab} />
          </div>
        </>
      }
    >
      {canReview && tab === "schedule" ? (
        <ScheduleView />
      ) : canReview && tab === "employees" ? (
        <EmployeesView onReviewCorrections={reviewCorrections} />
      ) : tab === "timeoff" ? (
        <TimeOffView />
      ) : tab === "swaps" || tab === "shifts" ? (
        <SwapsView />
      ) : tab === "availability" ? (
        <AvailabilityView />
      ) : !canReview && tab === "timecard" ? (
        <TimecardView />
      ) : (
        <CorrectionsView key={forEmployee} initialQuery={forEmployee} />
      )}
    </DashboardPage>
  );
}
