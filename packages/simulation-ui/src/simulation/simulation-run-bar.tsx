"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { List, Pause, Play, RotateCcw, X } from "lucide-react";
import {
  getPlayedEvents,
  getPlaybackEndTime,
  getPlaybackStartTime,
  PLAYBACK_SPEEDS,
  type SimulationPlaybackState,
} from "@orbit/sim-view";
import { EVENT_TONE_CLASSES, formatEvent } from "./event-format";

export interface SimulationRunBarProps {
  playback: SimulationPlaybackState;
  onPlaybackToggle(): void;
  onPlaybackSeek(time: number): void;
  onPlaybackRestart(): void;
  onPlaybackSpeedChange(speed: number): void;
}

export function SimulationRunBar({
  playback,
  onPlaybackToggle,
  onPlaybackSeek,
  onPlaybackRestart,
  onPlaybackSpeedChange,
}: SimulationRunBarProps) {
  const [eventView, setEventView] = useState<"formatted" | "raw">("formatted");
  const [eventsOpen, setEventsOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const playedEvents = getPlayedEvents(playback);
  const playbackStart = getPlaybackStartTime(playback);
  const playbackEnd = getPlaybackEndTime(playback);

  useEffect(() => {
    if (eventsOpen) {
      dialogRef.current?.focus();
    }
  }, [eventsOpen]);

  return (
    <>
      <section
        aria-label="Simulation playback"
        className="absolute bottom-4 left-1/2 flex h-28 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 items-stretch gap-3 overflow-hidden rounded-xl border border-neutral-300 bg-white/95 px-4 py-2.5 text-xs text-neutral-700 shadow-sm"
      >
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onPlaybackToggle}
              disabled={playback.events.length === 0}
              aria-label={
                playback.isPlaying ? "Pause replay" : "Play replay"
              }
              className="inline-flex h-8 items-center gap-1 rounded-md bg-indigo-600 px-2 text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              {playback.isPlaying ? (
                <Pause aria-hidden="true" size={14} />
              ) : (
                <Play aria-hidden="true" size={14} />
              )}
              {playback.isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              onClick={onPlaybackRestart}
              disabled={playback.events.length === 0}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-neutral-200 px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw aria-hidden="true" size={14} />
              Restart
            </button>
            <label className="ml-auto flex items-center gap-1.5">
              <span>Speed</span>
              <select
                aria-label="Replay speed"
                value={playback.speed}
                onChange={(event) =>
                  onPlaybackSpeedChange(Number(event.currentTarget.value))
                }
                className="h-8 rounded-md border border-neutral-200 bg-white px-1.5"
              >
                {PLAYBACK_SPEEDS.map((speed) => (
                  <option key={speed} value={speed}>
                    {speed}x
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2 font-mono">
            <span>{playback.currentTime.toFixed(1)}</span>
            <input
              type="range"
              aria-label="Seek simulation time"
              min={playbackStart}
              max={playbackEnd}
              step="0.1"
              value={playback.currentTime}
              disabled={
                playback.events.length === 0 || playbackStart === playbackEnd
              }
              onChange={(event) =>
                onPlaybackSeek(Number(event.currentTarget.value))
              }
              className="min-w-0 flex-1 accent-indigo-600"
            />
            <span>{playbackEnd}</span>
            <span className="shrink-0 text-neutral-500">
              {playedEvents.length}/{playback.events.length} events
            </span>
          </div>
        </div>
        <div
          aria-hidden="true"
          className="w-px shrink-0 self-stretch bg-neutral-200"
        />
        <div className="flex w-52 shrink-0 flex-col items-stretch justify-center gap-1.5">
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setEventsOpen(true)}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
          >
            <List aria-hidden="true" size={15} />
            <span>View events</span>
            <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 font-mono text-[11px] text-neutral-600">
              {playedEvents.length}/{playback.events.length}
            </span>
          </button>
          <p className="text-center text-[11px] leading-snug text-neutral-500">
            Full event details and payloads
          </p>
        </div>
      </section>
      {eventsOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-neutral-950/40 p-4 backdrop-blur-[1px]"
            onClick={() => setEventsOpen(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setEventsOpen(false);
              }
            }}
          >
            <div
              ref={dialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="replay-events-title"
              onClick={(event) => event.stopPropagation()}
              className="flex max-h-[85vh] w-[min(44rem,100%)] flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white text-neutral-900 shadow-2xl outline-none"
            >
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-neutral-100 px-5 py-4">
                <div>
                  <h2
                    id="replay-events-title"
                    className="text-base font-semibold"
                  >
                    Replayed events
                  </h2>
                  <p className="mt-1 font-mono text-xs text-neutral-500">
                    {playedEvents.length} of {playback.events.length} played ·
                    t={playback.currentTime.toFixed(1)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <div
                    role="group"
                    aria-label="Event display format"
                    className="inline-flex rounded-md border border-neutral-200 bg-neutral-50 p-0.5"
                  >
                    {(["formatted", "raw"] as const).map((view) => (
                      <button
                        key={view}
                        type="button"
                        aria-pressed={eventView === view}
                        onClick={() => setEventView(view)}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          eventView === view
                            ? "bg-white text-indigo-700 shadow-sm"
                            : "text-neutral-500 hover:text-neutral-800"
                        }`}
                      >
                        {view === "formatted" ? "Formatted" : "Raw"}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-label="Close replayed events"
                    onClick={() => setEventsOpen(false)}
                    className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100"
                  >
                    <X aria-hidden="true" size={16} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                {playback.events.length > 0 ? (
                  <ol
                    aria-label="Replayed simulation events"
                    aria-live="polite"
                    className="space-y-2"
                  >
                    {playedEvents.map((event) => {
                      if (eventView === "raw") {
                        return (
                          <li
                            key={event.seq}
                            className="rounded-lg border border-neutral-200 bg-neutral-50 p-3"
                          >
                            <div className="flex items-center justify-between gap-3 font-medium">
                              <span>
                                #{event.seq} ·{" "}
                                {event.type.replace(/_/g, " ")}
                              </span>
                              <span className="shrink-0 font-mono text-neutral-500">
                                t={event.time}
                              </span>
                            </div>
                            <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-xs">
                              {JSON.stringify(event.payload, null, 2)}
                            </pre>
                          </li>
                        );
                      }
                      const formatted = formatEvent(event);
                      return (
                        <li
                          key={event.seq}
                          className={`rounded-lg border border-l-4 border-neutral-200 bg-white px-3 py-2.5 ${EVENT_TONE_CLASSES[formatted.tone]}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <span className="font-semibold text-neutral-900">
                              #{event.seq} · {formatted.title}
                            </span>
                            <span className="shrink-0 font-mono text-neutral-500">
                              t={event.time}
                            </span>
                          </div>
                          <p className="mt-0.5 break-words text-sm text-neutral-600">
                            {formatted.summary}
                          </p>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="text-sm text-neutral-500">
                    No events were emitted for this run.
                  </p>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
