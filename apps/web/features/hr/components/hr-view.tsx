"use client";

import { useState } from "react";
import { DashboardPage, PageHeader, Tabs } from "@/components/ui";
import { useRole } from "@/lib/role";
import { CorrectionsView } from "./corrections-view";
import { EmployeesView } from "./employees-view";
import { MyPayView } from "./my-pay-view";
import { PayrollView } from "./payroll-view";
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
// The owner and the HR Admin run payroll; a supervisor is paid like anyone else, so sees their own pay.
const ownerTabs = [...reviewerTabs, { id: "payroll", label: "Payroll" }];
const supervisorTabs = [...reviewerTabs, { id: "pay", label: "My pay" }];
const employeeTabs = [
  { id: "timecard", label: "My timecard" },
  { id: "shifts", label: "My shifts" },
  { id: "corrections", label: "My requests" },
  { id: "timeoff", label: "Time off" },
  { id: "availability", label: "Availability" },
  { id: "pay", label: "My pay" },
];

// HR Management on the web, matching the mobile app: employees see their own time here,
// supervisors build the schedule and review their team's time, and the owner and the
// HR Admin do the same for the whole company and run payroll.
export function HrView() {
  const { role } = useRole();
  const canReview = role === "owner" || role === "supervisor" || role === "hr-admin";
  const tabs = role === "owner" || role === "hr-admin" ? ownerTabs : role === "supervisor" ? supervisorTabs : employeeTabs;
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
      {(role === "owner" || role === "hr-admin") && tab === "payroll" ? (
        <PayrollView />
      ) : tab === "pay" ? (
        <MyPayView />
      ) : canReview && tab === "schedule" ? (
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
