#pragma once

#include <api/simulator.hpp>
#include <cstddef>
#include <cstdint>
#include <model/ids.hpp>
#include <model/log.hpp>
#include <model/time.hpp>
#include <vector>

namespace factory::engine {

struct stock_point {
  time::tick time{0};
  std::int64_t level{0};
};

// Absolute stock levels observed for one (buffer, item) pair, in the order
// the stock_changed records arrived.
struct stock_series {
  buffer_id buffer;
  item_id item;
  std::vector<stock_point> points;
};

struct record_counts {
  std::uint64_t orders_released{0};
  std::uint64_t orders_completed{0};
  std::uint64_t orders_late{0};
  std::uint64_t orders_cancelled{0};
  std::uint64_t jobs_created{0};
  std::uint64_t jobs_moved{0};
  std::uint64_t steps_started{0};
  std::uint64_t steps_finished{0};
  std::int64_t good_quantity{0};
  std::int64_t scrap_quantity{0};
  std::uint64_t steps_interrupted{0};
  std::uint64_t resource_failures{0};
  std::uint64_t resource_repairs{0};
  std::uint64_t resource_shifts{0};
  std::uint64_t stock_changes{0};
  std::uint64_t stockout_events{0};

  friend bool operator==(const record_counts &,
                         const record_counts &) = default;
};

// One closed step execution: a step_started matched with its
// step_finished (or step_interrupted), by (job, step, resource). A
// step_finished with no matching open start closes a zero-length cycle
// (start == finish). Interrupted cycles carry good == scrap == 0 and are
// excluded from cycle-time statistics by consumers.
struct cycle_record {
  job_id job;
  step_id step;
  resource_id resource;
  time::tick start{0};
  time::tick finish{0};
  std::int64_t good{0};
  std::int64_t scrap{0};
  bool interrupted{false};

  friend bool operator==(const cycle_record &,
                         const cycle_record &) = default;
};

// A step_started not yet closed. Bounded by concurrently running steps.
struct open_cycle {
  job_id job;
  step_id step;
  resource_id resource;
  time::tick start{0};

  friend bool operator==(const open_cycle &, const open_cycle &) = default;
};

enum class down_kind { failed, off_shift };

// A closed resource-down interval [start, end): failure until repair, or
// off-shift until the next on-shift record.
struct down_interval {
  resource_id resource;
  time::tick start{0};
  time::tick end{0};
  down_kind kind{down_kind::failed};

  friend bool operator==(const down_interval &,
                         const down_interval &) = default;
};

// A resource-down interval still open when queried.
struct open_down {
  resource_id resource;
  time::tick since{0};
  down_kind kind{down_kind::failed};

  friend bool operator==(const open_down &, const open_down &) = default;
};

// Total busy days accumulated for one resource over closed cycles
// (sum of finish - start, clamped at >= 0 per cycle), in first-seen
// order. Cycles still open contribute nothing until they close.
struct resource_busy {
  resource_id resource;
  std::int64_t busy_days{0};

  friend bool operator==(const resource_busy &,
                         const resource_busy &) = default;
};

struct recorder_options {
  bool keep_log{true};
  factory::event_sink *downstream{nullptr};
};

// event_sink that stamps, optionally stores, forwards, and summarises
// every record it receives.
//
// - seq is assigned by the recorder, starting at 0 and strictly
//   increasing by one per record; any seq on the incoming record is
//   overwritten. The stamped record is the one stored and forwarded.
// - Every record is forwarded to the downstream sink (if any), in
//   arrival order, after the recorder's own storage/accumulators have
//   been updated with it.
// - When keep_log is false no record storage is retained at all; only
//   the online accumulators (counts, per-(buffer, item) stock series
//   built from stock_changed absolute levels, closed/open step cycles,
//   busy-day totals, down intervals, and completion/stock-out times)
//   are kept, so drain_log() returns empty while the accumulators
//   still reflect every record. These accumulators are exactly what
//   the KPI layer needs to recompute windowed KPIs without the log.
// - Series are kept in first-seen order (a vector searched linearly), so
//   nothing here depends on unordered-container iteration order.
class recorder final : public factory::event_sink {
public:
  explicit recorder(recorder_options options = {}) : _options(options) {}

  void on_record(const factory::log_record &record) override;

  // Stored records in arrival order, removed from the recorder. Always
  // empty when keep_log is false. Draining does not reset the seq
  // counter: the next record continues the strictly increasing sequence.
  [[nodiscard]] std::vector<factory::log_record> drain_log();

  [[nodiscard]] const std::vector<factory::log_record> &log() const noexcept {
    return _log;
  }
  [[nodiscard]] bool keep_log() const noexcept { return _options.keep_log; }
  // Seq the next received record will be stamped with.
  [[nodiscard]] std::uint64_t next_seq() const noexcept { return _next_seq; }

  [[nodiscard]] const std::vector<stock_series> &series() const noexcept {
    return _series;
  }
  [[nodiscard]] const stock_series *
  find_series(const buffer_id &buffer, const item_id &item) const noexcept;
  [[nodiscard]] const record_counts &counts() const noexcept {
    return _counts;
  }

  // KPI accumulators (see class comment). Cycles are in closing order;
  // open cycles in start order; busy totals in first-seen order.
  [[nodiscard]] const std::vector<cycle_record> &cycles() const noexcept {
    return _cycles;
  }
  [[nodiscard]] const std::vector<open_cycle> &open_cycles() const noexcept {
    return _open_cycles;
  }
  [[nodiscard]] const std::vector<down_interval> &
  down_intervals() const noexcept {
    return _down_intervals;
  }
  [[nodiscard]] const std::vector<open_down> &open_downs() const noexcept {
    return _open_downs;
  }
  [[nodiscard]] const std::vector<resource_busy> &busy() const noexcept {
    return _busy;
  }
  [[nodiscard]] const std::vector<time::tick> &
  order_completed_times() const noexcept {
    return _completed_times;
  }
  [[nodiscard]] const std::vector<time::tick> &
  order_late_times() const noexcept {
    return _late_times;
  }
  [[nodiscard]] const std::vector<time::tick> &
  stockout_times() const noexcept {
    return _stockout_times;
  }

  // Drop the cycle/down/time accumulators (bounded by the number of
  // jobs/steps seen). Counts, stock series, seq, and any retained log
  // are kept. The simulation layer calls this once KPIs are computed.
  void clear_cycle_data();

private:
  [[nodiscard]] std::size_t
  find_open_cycle(const job_id &job, const step_id &step,
                  const resource_id &resource) const noexcept;
  [[nodiscard]] std::size_t find_open_down(const resource_id &resource,
                                           down_kind kind) const noexcept;
  void close_cycle(std::size_t open_index, time::tick finish,
                   std::int64_t good, std::int64_t scrap, bool interrupted);
  resource_busy &busy_for(const resource_id &resource);

  void update_accumulators(const factory::log_record &record);
  stock_series &series_for(const buffer_id &buffer, const item_id &item);

  recorder_options _options;
  std::vector<factory::log_record> _log;
  std::uint64_t _next_seq{0};
  std::vector<stock_series> _series;
  record_counts _counts{};
  std::vector<cycle_record> _cycles;
  std::vector<open_cycle> _open_cycles;
  std::vector<down_interval> _down_intervals;
  std::vector<open_down> _open_downs;
  std::vector<resource_busy> _busy;
  std::vector<time::tick> _completed_times;
  std::vector<time::tick> _late_times;
  std::vector<time::tick> _stockout_times;
};

} // namespace factory::engine
