#include <engine/recorder.hpp>

#include <algorithm>
#include <limits>
#include <type_traits>
#include <variant>

namespace factory::engine {

void recorder::on_record(const factory::log_record &record) {
  factory::log_record stamped = record;
  stamped.seq = _next_seq;
  ++_next_seq;

  update_accumulators(stamped);
  if (_options.keep_log) {
    _log.push_back(stamped);
  }
  if (_options.downstream != nullptr) {
    _options.downstream->on_record(stamped);
  }
}

std::vector<factory::log_record> recorder::drain_log() {
  std::vector<factory::log_record> drained;
  drained.swap(_log);
  return drained;
}

void recorder::clear_cycle_data() {
  std::vector<cycle_record> empty_cycles;
  std::vector<open_cycle> empty_open;
  std::vector<down_interval> empty_down;
  std::vector<open_down> empty_open_down;
  std::vector<resource_busy> empty_busy;
  std::vector<time::tick> empty_times;
  _cycles.swap(empty_cycles);
  _open_cycles.swap(empty_open);
  _down_intervals.swap(empty_down);
  _open_downs.swap(empty_open_down);
  _busy.swap(empty_busy);
  _completed_times.swap(empty_times);
  std::vector<time::tick> empty_late;
  std::vector<time::tick> empty_stockout;
  _late_times.swap(empty_late);
  _stockout_times.swap(empty_stockout);
}

const stock_series *
recorder::find_series(const buffer_id &buffer,
                      const item_id &item) const noexcept {
  for (const stock_series &series : _series) {
    if (series.buffer == buffer && series.item == item) {
      return &series;
    }
  }
  return nullptr;
}

stock_series &recorder::series_for(const buffer_id &buffer,
                                   const item_id &item) {
  for (stock_series &series : _series) {
    if (series.buffer == buffer && series.item == item) {
      return series;
    }
  }
  _series.push_back(stock_series{buffer, item, {}});
  return _series.back();
}

std::size_t recorder::find_open_cycle(const job_id &job, const step_id &step,
                                      const resource_id &resource) const noexcept {
  for (std::size_t i = 0; i < _open_cycles.size(); ++i) {
    const open_cycle &open = _open_cycles[i];
    if (open.job == job && open.step == step && open.resource == resource) {
      return i;
    }
  }
  return std::numeric_limits<std::size_t>::max();
}

std::size_t recorder::find_open_down(const resource_id &resource,
                                     down_kind kind) const noexcept {
  for (std::size_t i = 0; i < _open_downs.size(); ++i) {
    if (_open_downs[i].resource == resource &&
        _open_downs[i].kind == kind) {
      return i;
    }
  }
  return std::numeric_limits<std::size_t>::max();
}

resource_busy &recorder::busy_for(const resource_id &resource) {
  for (resource_busy &entry : _busy) {
    if (entry.resource == resource) {
      return entry;
    }
  }
  _busy.push_back(resource_busy{resource, 0});
  return _busy.back();
}

void recorder::close_cycle(std::size_t open_index, time::tick finish,
                           std::int64_t good, std::int64_t scrap,
                           bool interrupted) {
  const open_cycle open = _open_cycles[open_index];
  _open_cycles.erase(_open_cycles.begin() +
                     static_cast<std::ptrdiff_t>(open_index));
  _cycles.push_back(cycle_record{open.job, open.step, open.resource,
                                 open.start, finish, good, scrap, interrupted});
  const std::int64_t days = finish - open.start;
  if (days > 0) {
    busy_for(open.resource).busy_days += days;
  } else {
    (void)busy_for(open.resource);
  }
}

void recorder::update_accumulators(const factory::log_record &record) {
  std::visit(
      [this, &record](const auto &payload) {
        using payload_t = std::decay_t<decltype(payload)>;

        if constexpr (std::is_same_v<payload_t, factory::order_released>) {
          ++_counts.orders_released;
        } else if constexpr (std::is_same_v<payload_t,
                                             factory::order_completed>) {
          ++_counts.orders_completed;
          _completed_times.push_back(record.time);
          if (payload.late) {
            ++_counts.orders_late;
            _late_times.push_back(record.time);
          }
        } else if constexpr (std::is_same_v<payload_t,
                                             factory::order_cancelled>) {
          ++_counts.orders_cancelled;
        } else if constexpr (std::is_same_v<payload_t,
                             factory::job_created>) {
          ++_counts.jobs_created;
        } else if constexpr (std::is_same_v<payload_t, factory::job_moved>) {
          ++_counts.jobs_moved;
        } else if constexpr (std::is_same_v<payload_t,
                             factory::step_started>) {
          ++_counts.steps_started;
          const std::size_t existing = find_open_cycle(
              payload.job, payload.step, payload.resource);
          if (existing != std::numeric_limits<std::size_t>::max()) {
            // A restart without an intervening finish/interrupt closes
            // the previous attempt as interrupted at this start time.
            close_cycle(existing, record.time, 0, 0, true);
          }
          _open_cycles.push_back(open_cycle{payload.job, payload.step,
                                            payload.resource, record.time});
        } else if constexpr (std::is_same_v<payload_t,
                                             factory::step_finished>) {
          ++_counts.steps_finished;
          _counts.good_quantity += payload.good;
          _counts.scrap_quantity += payload.scrap;
          const std::size_t existing = find_open_cycle(
              payload.job, payload.step, payload.resource);
          if (existing != std::numeric_limits<std::size_t>::max()) {
            close_cycle(existing, record.time, payload.good, payload.scrap,
                        false);
          } else {
            _cycles.push_back(cycle_record{payload.job, payload.step,
                                           payload.resource, record.time,
                                           record.time, payload.good,
                                           payload.scrap, false});
            (void)busy_for(payload.resource);
          }
        } else if constexpr (std::is_same_v<payload_t,
                                             factory::step_interrupted>) {
          ++_counts.steps_interrupted;
          const std::size_t existing = find_open_cycle(
              payload.id, payload.step, payload.resource);
          if (existing != std::numeric_limits<std::size_t>::max()) {
            close_cycle(existing, record.time, 0, 0, true);
          }
        } else if constexpr (std::is_same_v<payload_t,
                             factory::resource_failed>) {
          ++_counts.resource_failures;
          if (find_open_down(payload.resource, down_kind::failed) ==
              std::numeric_limits<std::size_t>::max()) {
            _open_downs.push_back(
                open_down{payload.resource, record.time, down_kind::failed});
          }
        } else if constexpr (std::is_same_v<payload_t,
                             factory::resource_repaired>) {
          ++_counts.resource_repairs;
          const std::size_t existing =
              find_open_down(payload.resource, down_kind::failed);
          if (existing != std::numeric_limits<std::size_t>::max()) {
            const open_down open = _open_downs[existing];
            _open_downs.erase(_open_downs.begin() +
                              static_cast<std::ptrdiff_t>(existing));
            _down_intervals.push_back(down_interval{payload.resource,
                                                    open.since, record.time,
                                                    down_kind::failed});
          }
        } else if constexpr (std::is_same_v<payload_t,
                             factory::resource_shift>) {
          ++_counts.resource_shifts;
          if (!payload.on_shift) {
            if (find_open_down(payload.resource, down_kind::off_shift) ==
                std::numeric_limits<std::size_t>::max()) {
              _open_downs.push_back(open_down{payload.resource, record.time,
                                              down_kind::off_shift});
            }
          } else {
            const std::size_t existing =
                find_open_down(payload.resource, down_kind::off_shift);
            if (existing != std::numeric_limits<std::size_t>::max()) {
              const open_down open = _open_downs[existing];
              _open_downs.erase(_open_downs.begin() +
                                static_cast<std::ptrdiff_t>(existing));
              _down_intervals.push_back(down_interval{payload.resource,
                                                      open.since, record.time,
                                                      down_kind::off_shift});
            }
          }
        } else if constexpr (std::is_same_v<payload_t,
                                             factory::stock_changed>) {
          ++_counts.stock_changes;
          // The series tracks the absolute level carried by the record,
          // not a running sum of deltas.
          series_for(payload.buffer, payload.item)
              .points.push_back(stock_point{record.time, payload.level});
        } else if constexpr (std::is_same_v<payload_t, factory::stock_out>) {
          ++_counts.stockout_events;
          _stockout_times.push_back(record.time);
        } else { // factory::day_snapshot: no accumulator to update
          // Snapshot records carry no KPI-bearing transition; ignore them
          // rather than miscounting them as stock-outs.
        }
      },
      record.paylod);
}

} // namespace factory::engine
