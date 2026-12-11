#pragma once

#include <model/factory_def.hpp>
#include <model/log.hpp>
#include <model/report.hpp>
#include <model/scenario.hpp>
#include <model/schematic.hpp>
#include <model/snapshot.hpp>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace factory {

template <class T> struct parse_result {
  std::optional<T> value;
  std::vector<diagnostic> diagnostics;
};

[[nodiscard]] parse_result<factory_def> parse_factory(std::string_view json);
[[nodiscard]] parse_result<schematic> parse_schematic(std::string_view json);

// Renders a snapshot as exactly the `day_snapshot` event payload object:
// {"buffers":[...],"resources":[...],"jobs":[...]} with ids as strings,
// resource status as idle|busy|down|off_shift, and resources[].current_job
// always present (string, or null when the resource has no current job;
// never omitted). The snapshot's time/last_seq are envelope data (the
// NDJSON record's time/seq), not payload keys, so they are not rendered.
[[nodiscard]] std::string to_json(const snapshot &model);

[[nodiscard]] std::string to_ndjson(std::span<const log_record> log);

// Renders the trailing `run_summary` NDJSON record for a finished run
// (U8): one line {"seq":<seq>,"time":<horizon>,"type":"run_summary",
// "payload":{"kpis":{...},"meta":{...}}} terminated by '\n'. Exact
// payload keys (pinned in backend/internal/simdomain, backend/openapi.yaml,
// and core/tests/schematic_test.cpp):
//   kpis: windowStart, windowEnd, products[{product, completed,
//     throughputPerTick, meanCycleTime, p95CycleTime}],
//     resources[{resource, utilization, downtimeFraction, jobsProcessed}],
//     buffers[{buffer, meanLevel, maxLevel, meanWait}], meanWip,
//     ordersCompleted, ordersLate, stockoutEvents
//   meta: seed (= report.meta.seed), horizonDays (= report.meta.end_time),
//     warmupDays (= report.kpis.window_start), eventsProcessed
//     (= report.meta.events_processed; simulation log records only,
//     excluding day_snapshot and this summary record), modelHash,
//     scenarioHash, libraryVersion (= report.meta.library_version,
//     populated by finish() with k_library_version)
// Envelope time is report.meta.end_time (the horizon), so the record's
// time is non-decreasing after the final day_snapshot at the same time.
// Numbers use the default ostream formatting (shortest round-trip at
// 6 significant digits), matching to_ndjson's integer rendering style.
[[nodiscard]] std::string to_run_summary_ndjson(const run_report &report,
                                                std::uint64_t seq);

// Lowercase 16-hex-digit FNV-1a hashes over canonical, sorted-by-id
// serializations (never std::hash, so they are stable across runs and
// platforms). Equal models hash equally regardless of input vector order.
[[nodiscard]] std::string hash_of(const factory_def &model);
[[nodiscard]] std::string hash_of(const scenario &model);

} // namespace factory
