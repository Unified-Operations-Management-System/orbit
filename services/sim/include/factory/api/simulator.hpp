#pragma once

#include <cstdint>
#include <memory>
#include <model/commands.hpp>
#include <model/factory_def.hpp>
#include <model/kpi.hpp>
#include <model/log.hpp>
#include <model/report.hpp>
#include <model/scenario.hpp>
#include <model/snapshot.hpp>
#include <model/time.hpp>
#include <span>
#include <vector>

namespace factory {

// The U4 compiled schematic bundle (engine/compile.hpp). Forward
// declared here so this public header does not depend on engine
// internals; the definition is completed in simulator.cpp, which owns
// a copy of the bundle for the lifetime of a simulation.
namespace engine {
struct compiled_schematic;
} // namespace engine

[[nodiscard]] std::vector<diagnostic> validate(const factory_def &model);

[[nodiscard]] std::vector<diagnostic> validate(const factory_def &model,
                                               const scenario &s);

[[nodiscard]] bool has_errors(std::span<const diagnostic> diagnostics);

class event_sink {
public:
  virtual ~event_sink() = default;
  virtual void on_record(const log_record &record) = 0;
};

struct run_options {
  // Driver snapshot cadence in ticks (days for compiled models):
  //   0   - no per-day driver snapshots; finish() appends exactly one
  //         final snapshot at the horizon.
  //   1   - snapshot after each crossed day boundary (after that day's
  //         kernel events), so a full run has `horizon` snapshots.
  //   N>1 - snapshot at day boundaries divisible by N, plus a final
  //         horizon snapshot from finish() when none exists at the
  //         horizon.
  // The free run()/run_replications() entry points treat 0 as 1 (daily,
  // the CLI-facing default); a simulation built directly with 0 keeps
  // the finish-only meaning above.
  time::duration snapshot_interval{0};
  bool keep_log{true};
  bool compute_kpis{true};
  event_sink *sink{nullptr};
};

// Closed-loop convenience run: validate, drive day-by-day to the
// horizon, finish, and return the report. An invalid model/scenario
// yields a report with status invalid_input and error diagnostics.
[[nodiscard]] run_report run(const factory_def &model, const scenario &s,
                             const run_options &opts = {});

struct replication_options {
  int replications{1};
  std::uint64_t base_seed{1};
  unsigned threads{0};
  run_options run;
};

// Sequential replications (no threads; `threads` is accepted for
// forward compatibility and ignored). Replication i runs with
// scenario.seed = base_seed + i, so replication 0 equals
// run(model, scenario-with-seed-base_seed, opts.run).
[[nodiscard]] std::vector<run_report>
run_replications(const factory_def &model, const scenario &s,
                 const replication_options &opts);

// KPIs over the inclusive tick window [window_start, window_end],
// rebuilt from a retained log. This builds the same accumulators the
// recorder maintains online (matched step cycles, busy/down intervals,
// completion and stock-out times, stock series) and applies the same
// window filtering, so both paths report identical values for the
// same events. Approximations (documented in simulator.cpp): cycle
// time is step_started..step_finished per job; buffer mean/wait come
// from stock_changed absolute levels (mean_wait is 0: the log carries
// no wait timestamps); utilization subtracts down/off-shift overlap
// from busy step intervals; mean_wip is mean in-process (started but
// not finished) jobs.
[[nodiscard]] kpi_report compute_kpis(const factory_def &model,
                                      std::span<const log_record> log,
                                      time::tick window_start,
                                      time::tick window_end);

class simulation {
public:
  // Factory/scenario entry point. Builds a runtime world synthesized
  // from the factory_def (routings become processor blocks, transports
  // become pending queues, finished-good/order products gain sink
  // behaviour; see simulator.cpp for the exact rules and limits,
  // including ignored scenario.demand and init_state.wip entries).
  simulation(const factory_def &model, const scenario &s,
             const run_options &opts = {});

  // Compiled-bundle entry point (U4). Seed, horizon, and warmup come
  // from bundle.scenario (copied); the bundle's world_spec/factory
  // drive buffers, resources, steps, and transports exactly as
  // compiled. To vary the seed, copy the bundle and edit
  // scenario.seed before constructing.
  simulation(const engine::compiled_schematic &bundle,
             const run_options &opts = {});

  ~simulation();

  simulation(simulation &&) noexcept;
  simulation &operator=(simulation &&) noexcept;

  simulation(const simulation &) = delete;
  simulation &operator=(const simulation &) = delete;

  [[nodiscard]] time::tick now() const;
  [[nodiscard]] bool finished() const;

  // Exactly one kernel dispatch (plus lazy kernel start on first use).
  // This low-level step applies no scheduled/deferred commands and
  // takes no driver snapshot; days crossed only via step() are not
  // revisited by a later run_until(). Returns false once the kernel
  // is done/idle at the horizon.
  bool step();

  // Advance day-by-day to `t` (clamped to the horizon): at each day
  // start, due scheduled commands and queued inject() commands are
  // applied, then the kernel runs to that day, then a snapshot is
  // taken when the snapshot interval is due.
  void run_until(time::tick t);

  // Drive day-by-day to the horizon without finishing the kernel or
  // building a report (finish() does both).
  void run_to_end();

  // release_order releases immediately at now() (order_released is
  // emitted synchronously and the sink order pool is seeded);
  // cancel_order cancels an open order immediately (order_cancelled);
  // set_resource_online / force_breakdown / change_policy are queued
  // and applied at the next day-start driver boundary.
  void inject(const command &cmd);

  [[nodiscard]] std::vector<log_record> drain_log();

  // Current state snapshot (does not append to the driver's stored
  // snapshots). last_seq is the recorder's last assigned seq (0 when
  // no record has been emitted yet).
  [[nodiscard]] snapshot snap() const;

  // Drive to the horizon (unless invalid/finished), compute KPIs over
  // [warmup, horizon], and return the report. Idempotent: later calls
  // return the cached first report unchanged.
  [[nodiscard]] run_report finish();

private:
  struct impl;
  std::unique_ptr<impl> _impl;
};

} // namespace factory
