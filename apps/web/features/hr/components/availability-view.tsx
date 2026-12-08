"use client";

import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Panel } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, type DayAvailability } from "../api";
import { formatStamp } from "../format";

const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "24:00" can't go in a time input; show it as the last quarter hour and send it back as 24:00. */
const toInput = (hhmm: string) => (hhmm === "24:00" ? "23:59" : hhmm);
const fromInput = (v: string) => (v === "23:59" || v === "00:00" ? null : v);

type Row = DayAvailability & { allDay: boolean };

const rowsOf = (days: DayAvailability[]): Row[] =>
  days.map((d) => ({ ...d, allDay: d.from === "00:00" && d.to === "24:00" }));

// SCRUM-12: employees say which days and hours they can work. Supervisors see it on the
// schedule, and the API won't let them book a shift outside it.
export function AvailabilityView() {
  const { role } = useRole();
  const [rows, setRows] = useState<Row[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/hr/availability", { headers: authHeaders(role) }).then(({ data, error }) => {
      if (!live) return;
      if (error) return setLoadError(problemMessage(error));
      setRows(rowsOf(data.days));
      setUpdatedAt(data.updatedAt);
    });
    return () => {
      live = false;
    };
  }, [role]);

  const change = (i: number, patch: Partial<Row>) => {
    setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setDirty(true);
    setNotice(undefined);
  };

  const save = async () => {
    if (!role) return;
    setSaving(true);
    const days = rows.map(({ weekday, available, allDay, from, to }) =>
      available && !allDay ? { weekday, available, from, to } : { weekday, available, from: "00:00", to: "24:00" },
    );
    const { data, error } = await browserApi.PUT("/hr/availability", { headers: authHeaders(role), body: { days } });
    setSaving(false);
    if (error) return setSaveError(problemMessage(error));
    setSaveError(undefined);
    setRows(rowsOf(data.days));
    setUpdatedAt(data.updatedAt);
    setDirty(false);
    setNotice("Availability saved. Your supervisor sees it when they plan the schedule.");
  };

  const offDays = rows.filter((r) => !r.available).length;

  return (
    <Panel
      title="My availability"
      className="flex-1"
      actions={
        <Button onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? "Saving…" : "Save availability"}
        </Button>
      }
      filters={
        <p className="text-muted">
          {updatedAt ? `Last changed ${formatStamp(updatedAt)}. ` : "You haven't set this yet, so you can be scheduled any day. "}
          {offDays ? `Not available ${offDays} day${offDays === 1 ? "" : "s"} a week.` : "Available every day."}
        </p>
      }
    >
      {notice ? (
        <div className="mb-3">
          <Alert tone="success" title={notice} />
        </div>
      ) : null}
      {saveError ? (
        <div className="mb-3">
          <Alert tone="error" title={saveError} />
        </div>
      ) : null}
      {loadError ? (
        <Alert tone="error" title={`Couldn't load your availability: ${loadError}`} />
      ) : rows.length === 0 ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <ul>
          {rows.map((r, i) => (
            <li key={r.weekday} className="grid items-center gap-3 border-t border-line py-3 md:grid-cols-[10rem_10rem_10rem_1fr]">
              <span className="font-bold">{dayNames[r.weekday - 1]}</span>
              <Checkbox label="Available" checked={r.available} onChange={(e) => change(i, { available: e.target.checked })} />
              {r.available ? (
                <Checkbox
                  label="All day"
                  checked={r.allDay}
                  onChange={(e) => change(i, e.target.checked ? { allDay: true } : { allDay: false, from: "08:00", to: "16:00" })}
                />
              ) : (
                <span className="text-muted">Can&apos;t work</span>
              )}
              {r.available && !r.allDay ? (
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    step={900}
                    aria-label={`${dayNames[r.weekday - 1]} from`}
                    value={toInput(r.from)}
                    onChange={(e) => change(i, { from: e.target.value || "00:00" })}
                    className="border border-line bg-paper px-2 py-1"
                  />
                  <span className="text-muted">to</span>
                  <input
                    type="time"
                    step={900}
                    aria-label={`${dayNames[r.weekday - 1]} to`}
                    value={toInput(r.to)}
                    onChange={(e) => change(i, { to: fromInput(e.target.value) ?? "24:00" })}
                    className="border border-line bg-paper px-2 py-1"
                  />
                </div>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
