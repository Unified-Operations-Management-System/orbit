#include <api/serialize.hpp>
#include <api/simulator.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <engine/blocks.hpp>
#include <engine/compile.hpp>
#include <engine/recorder.hpp>
#include <engine/rng.hpp>
#include <kernel/kernel.hpp>
#include <limits>
#include <map>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

// ---------------------------------------------------------------------------
// Simulation API (U6): closed deterministic day loop over the U5 kernel
// block adapters, driven through the U3 recorder.
//
// Two entry shapes converge on one impl:
//  - compiled bundle (U4 engine::compiled_schematic): the copied bundle's
//    world_spec/factory/scenario drive everything exactly as compiled.
//  - factory_def + scenario: a world_spec is synthesized from the model
//    (see build_synth_world) and run through the same block machinery.
//
// Day driver: for day = now+1 .. horizon: apply due scheduled commands
// and queued inject() commands at the day-start boundary, then
// kernel.run_until(day), then snapshot when the interval is due.
// Scenario orders are all seeded into the runtime World at construction
// (U5 runtime_world::add_order); the owning sink block emits
// order_released when each order comes due (at kernel init for day 0,
// during the sink day-pull afterwards), so the driver never emits
// releases itself for scenario orders. inject(release_order) is the
// exception: it releases immediately at now().
//
// Factory-path synthesis rules and limits (documented per U6):
//  - one processor block per routing step: block id is the step id with
//    a trailing "/step" stripped (compiler convention), else the step
//    id itself. Emitted step ids are therefore "<block>/step" from the
//    U5 adapter; for non-compiler factory_defs that is a limitation.
//  - one unit in / one unit out per step job, whatever the BOM
//    quantities say; processing days are sampled once from the step
//    process_time distribution (per-block process_time RNG stream);
//    scrap basis points derive from step yield.
//  - transports become pending queues with sampled travel delays.
//  - sink behaviour: finished-good and order-product items attach a
//    sink (unlimited quota) to the first producing processor block, or
//    to a standalone sink block owning that item's unclaimed buffers.
//    Without a claimed buffer/producer the sink can release orders but
//    cannot complete them.
//  - scenario.demand and scenario.init_state.wip are ignored: the U5
//    machinery has no demand generator or mid-step WIP seeding.
//    init_state.buffers seed buffer levels (first matching item per
//    buffer; other items in the same buffer are dropped).
//  - calendars apply from the step's first eligible resource; manual
//    set_resource_online applies through the World's manual on-shift
//    flag, which calendars override.
//  - force_breakdown is approximated at the driver boundary: a
//    resource_failed record, processor off-shift suspension via the
//    manual flag, and a resource_repaired record after repair_time.
// ---------------------------------------------------------------------------

namespace factory {
namespace {

using namespace factory::engine; // NOLINT(implementation detail, this TU only)

constexpr std::int64_t kUnlimited = std::numeric_limits<std::int64_t>::max() / 4;

[[nodiscard]] bool buffer_exists(const factory_def &model,
                                 const std::string &id) {
  for (const buffer_def &buffer : model.buffers) {
    if (buffer.id.str() == id) {
      return true;
    }
  }
  return false;
}

void add_diag(std::vector<diagnostic> &diags, severity sev, std::string path,
              std::string message) {
  diags.push_back(diagnostic{sev, std::move(path), std::move(message)});
}

// Structural factory checks (U6 validate). Scenario checks live in the
// scenario overload below.
[[nodiscard]] std::vector<diagnostic> validate_factory(
    const factory_def &model) {
  std::vector<diagnostic> diags;
  for (std::size_t i = 0; i < model.buffers.size(); ++i) {
    const buffer_def &buffer = model.buffers[i];
    if (buffer.capacity.has_value() && buffer.capacity.value() < 0) {
      add_diag(diags, severity::error,
               "$.buffers[" + std::to_string(i) + "].capacity",
               "buffer capacity must not be negative");
    }
  }
  for (std::size_t i = 0; i < model.resources.size(); ++i) {
    if (model.resources[i].units < 1) {
      add_diag(diags, severity::error,
               "$.resources[" + std::to_string(i) + "].units",
               "resource units must be at least 1");
    }
  }
  for (std::size_t r = 0; r < model.routings.size(); ++r) {
    for (std::size_t s = 0; s < model.routings[r].steps.size(); ++s) {
      const step_def &step = model.routings[r].steps[s];
      const std::string base = "$.routings[" + std::to_string(r) +
                               "].steps[" + std::to_string(s) + "]";
      if (!buffer_exists(model, step.input_buffer.str())) {
        add_diag(diags, severity::error, base + ".inputBuffer",
                 "step input buffer \"" + step.input_buffer.str() +
                     "\" does not exist");
      }
      if (!buffer_exists(model, step.output_buffer.str())) {
        add_diag(diags, severity::error, base + ".outputBuffer",
                 "step output buffer \"" + step.output_buffer.str() +
                     "\" does not exist");
      }
      if (!std::isfinite(step.yield) || step.yield < 0.0 || step.yield > 1.0) {
        add_diag(diags, severity::error, base + ".yield",
                 "step yield must be between 0 and 1");
      }
    }
  }
  for (std::size_t i = 0; i < model.transports.size(); ++i) {
    const transport_def &transport = model.transports[i];
    const std::string base = "$.transports[" + std::to_string(i) + "]";
    if (!buffer_exists(model, transport.from.str())) {
      add_diag(diags, severity::error, base + ".from",
               "transport from-buffer \"" + transport.from.str() +
                   "\" does not exist");
    }
    if (!buffer_exists(model, transport.to.str())) {
      add_diag(diags, severity::error, base + ".to",
               "transport to-buffer \"" + transport.to.str() +
                   "\" does not exist");
    }
  }
  return diags;
}

// ---------------------------------------------------------------------------
// KPI core shared by the online (recorder) and standalone (log) paths.
// Window is inclusive for event counts ([start, end] ticks) and
// half-open for interval lengths ([start, end)); the rate denominator
// is end - start elapsed ticks. See compute_kpis() for approximations.
// ---------------------------------------------------------------------------

struct kpi_events {
  std::vector<cycle_record> cycles;
  std::vector<open_cycle> open_cycles;
  std::vector<down_interval> down_intervals;
  std::vector<open_down> open_downs;
  std::vector<time::tick> completed_times;
  std::vector<time::tick> late_times;
  std::vector<time::tick> stockout_times;
  std::vector<stock_series> series;
};

[[nodiscard]] kpi_events events_from_recorder(const recorder &rec) {
  kpi_events events;
  events.cycles = rec.cycles();
  events.open_cycles = rec.open_cycles();
  events.down_intervals = rec.down_intervals();
  events.open_downs = rec.open_downs();
  events.completed_times = rec.order_completed_times();
  events.late_times = rec.order_late_times();
  events.stockout_times = rec.stockout_times();
  events.series = rec.series();
  return events;
}

// Feeding the log through a throwaway recorder guarantees the standalone
// path builds byte-identical accumulators to the online path.
[[nodiscard]] kpi_events events_from_log(
    std::span<const log_record> log) {
  recorder replay(recorder_options{.keep_log = false, .downstream = nullptr});
  for (const log_record &record : log) {
    replay.on_record(record);
  }
  return events_from_recorder(replay);
}

struct segment {
  time::tick start{0};
  time::tick end{0};
};

[[nodiscard]] std::vector<segment>
merged_segments(std::vector<segment> segments, time::tick window_start,
                time::tick window_end) {
  std::vector<segment> clipped;
  clipped.reserve(segments.size());
  for (const segment &seg : segments) {
    const time::tick start = std::max(seg.start, window_start);
    const time::tick end = std::min(seg.end, window_end);
    if (start < end) {
      clipped.push_back(segment{start, end});
    }
  }
  std::sort(clipped.begin(), clipped.end(),
            [](const segment &a, const segment &b) {
              if (a.start != b.start) {
                return a.start < b.start;
              }
              return a.end < b.end;
            });
  std::vector<segment> merged;
  for (const segment &seg : clipped) {
    if (!merged.empty() && seg.start <= merged.back().end) {
      merged.back().end = std::max(merged.back().end, seg.end);
    } else {
      merged.push_back(seg);
    }
  }
  return merged;
}

[[nodiscard]] std::int64_t segments_length(
    const std::vector<segment> &segments) {
  std::int64_t total = 0;
  for (const segment &seg : segments) {
    total += seg.end - seg.start;
  }
  return total;
}

[[nodiscard]] std::int64_t overlap_length(
    const std::vector<segment> &lhs, const std::vector<segment> &rhs) {
  std::int64_t total = 0;
  std::size_t i = 0;
  std::size_t j = 0;
  while (i < lhs.size() && j < rhs.size()) {
    const time::tick start = std::max(lhs[i].start, rhs[j].start);
    const time::tick end = std::min(lhs[i].end, rhs[j].end);
    if (start < end) {
      total += end - start;
    }
    if (lhs[i].end <= rhs[j].end) {
      ++i;
    } else {
      ++j;
    }
  }
  return total;
}

[[nodiscard]] std::int64_t count_in_window(
    const std::vector<time::tick> &times, time::tick window_start,
    time::tick window_end) {
  std::int64_t count = 0;
  for (const time::tick time : times) {
    if (time >= window_start && time <= window_end) {
      ++count;
    }
  }
  return count;
}

[[nodiscard]] std::int64_t
level_at(const stock_series &series, time::tick tick) {
  std::int64_t level = 0;
  for (const stock_point &point : series.points) {
    if (point.time <= tick) {
      level = point.level;
    }
  }
  return level;
}

[[nodiscard]] double
p95_from_histogram(const std::map<time::tick, std::int64_t> &histogram,
                   std::int64_t count) {
  if (count <= 0) {
    return 0.0;
  }
  const std::int64_t need = (95 * count + 99) / 100; // nearest-rank, ceil
  std::int64_t cumulative = 0;
  for (const auto &[duration, amount] : histogram) {
    cumulative += amount;
    if (cumulative >= need) {
      return static_cast<double>(duration);
    }
  }
  return 0.0;
}

[[nodiscard]] kpi_report compute_kpis_impl(const factory_def &model,
                                           const kpi_events &events,
                                           time::tick window_start,
                                           time::tick window_end) {
  kpi_report report;
  report.window_start = window_start;
  report.window_end = window_end;
  const std::int64_t elapsed =
      window_end > window_start ? window_end - window_start : 0;
  const double elapsed_d = static_cast<double>(elapsed);

  report.orders_completed =
      count_in_window(events.completed_times, window_start, window_end);
  report.orders_late =
      count_in_window(events.late_times, window_start, window_end);
  report.stockout_events =
      count_in_window(events.stockout_times, window_start, window_end);

  const auto cycle_in_window = [&](const cycle_record &cycle) {
    return cycle.finish >= window_start && cycle.finish <= window_end;
  };

  // Products, in routing first-seen order.
  struct product_acc {
    item_id product;
    std::int64_t completed{0};
    std::map<time::tick, std::int64_t> histogram;
    std::int64_t duration_sum{0};
    std::int64_t duration_count{0};
  };
  std::vector<product_acc> products;
  for (const routing_def &routing : model.routings) {
    std::vector<std::string> step_ids;
    for (const step_def &step : routing.steps) {
      step_ids.push_back(step.id.str());
    }
    product_acc *acc = nullptr;
    for (product_acc &candidate : products) {
      if (candidate.product == routing.product) {
        acc = &candidate;
        break;
      }
    }
    if (acc == nullptr) {
      products.push_back(product_acc{routing.product, 0, {}, 0, 0});
      acc = &products.back();
    }
    for (const cycle_record &cycle : events.cycles) {
      if (cycle.interrupted || !cycle_in_window(cycle)) {
        continue;
      }
      bool member = false;
      for (const std::string &step_id : step_ids) {
        if (cycle.step.str() == step_id) {
          member = true;
          break;
        }
      }
      if (!member) {
        continue;
      }
      acc->completed += cycle.good;
      const time::tick duration = std::max<time::tick>(0, cycle.finish - cycle.start);
      acc->histogram[duration] += 1;
      acc->duration_sum += duration;
      acc->duration_count += 1;
    }
  }
  for (const product_acc &acc : products) {
    product_kpi kpi;
    kpi.product = acc.product;
    kpi.completed = acc.completed;
    kpi.throughput_per_tick = elapsed_d > 0.0
                                  ? static_cast<double>(acc.completed) / elapsed_d
                                  : 0.0;
    kpi.mean_cycle_time = acc.duration_count > 0
                              ? static_cast<double>(acc.duration_sum) /
                                    static_cast<double>(acc.duration_count)
                              : 0.0;
    kpi.p95_cycle_time =
        p95_from_histogram(acc.histogram, acc.duration_count);
    report.products.push_back(std::move(kpi));
  }

  // Resources, in factory order. Busy = union of step intervals clipped
  // to the window, minus overlap with failure/off-shift down time.
  // Union (not sum) assumes a single busy job per resource at a time,
  // which matches the one-adapter-per-block machinery.
  for (const resource_def &resource : model.resources) {
    std::vector<segment> busy_raw;
    std::vector<segment> down_raw;
    std::int64_t jobs_processed = 0;
    for (const cycle_record &cycle : events.cycles) {
      if (cycle.resource != resource.id) {
        continue;
      }
      busy_raw.push_back(segment{cycle.start, cycle.finish});
      if (!cycle.interrupted && cycle_in_window(cycle)) {
        ++jobs_processed;
      }
    }
    for (const open_cycle &open : events.open_cycles) {
      if (open.resource == resource.id) {
        busy_raw.push_back(segment{open.start, window_end});
      }
    }
    for (const down_interval &down : events.down_intervals) {
      if (down.resource == resource.id) {
        down_raw.push_back(segment{down.start, down.end});
      }
    }
    for (const open_down &open : events.open_downs) {
      if (open.resource == resource.id) {
        down_raw.push_back(segment{open.since, window_end});
      }
    }
    const std::vector<segment> busy =
        merged_segments(busy_raw, window_start, window_end);
    const std::vector<segment> down =
        merged_segments(down_raw, window_start, window_end);
    const std::int64_t busy_net =
        segments_length(busy) - overlap_length(busy, down);
    const std::int64_t units = std::max<std::int64_t>(1, resource.units);
    resource_kpi kpi;
    kpi.resource = resource.id;
    if (elapsed_d > 0.0) {
      const double utilization =
          static_cast<double>(busy_net) / (elapsed_d * static_cast<double>(units));
      kpi.utilization = std::clamp(utilization, 0.0, 1.0);
      const double downtime =
          static_cast<double>(segments_length(down)) / elapsed_d;
      kpi.downtime_fraction = std::clamp(downtime, 0.0, 1.0);
    }
    kpi.jobs_processed = jobs_processed;
    report.resources.push_back(std::move(kpi));
  }

  // Buffers, in factory order. Mean level is the time-weighted average
  // of absolute stock_changed levels (level before the first observed
  // change is approximated as 0); max is the simultaneous total across
  // items at each change boundary. mean_wait stays 0 (no wait data).
  for (const buffer_def &buffer : model.buffers) {
    std::vector<const stock_series *> items;
    for (const stock_series &series : events.series) {
      if (series.buffer == buffer.id) {
        items.push_back(&series);
      }
    }
    buffer_kpi kpi;
    kpi.buffer = buffer.id;
    if (elapsed_d > 0.0 && !items.empty()) {
      double mean_total = 0.0;
      for (const stock_series *series : items) {
        double area = 0.0;
        std::int64_t current = level_at(*series, window_start);
        time::tick previous = window_start;
        for (const stock_point &point : series->points) {
          if (point.time <= window_start) {
            continue;
          }
          if (point.time >= window_end) {
            break;
          }
          area += static_cast<double>(current) *
                  static_cast<double>(point.time - previous);
          current = point.level;
          previous = point.time;
        }
        area += static_cast<double>(current) *
                static_cast<double>(window_end - previous);
        mean_total += area / elapsed_d;
      }
      kpi.mean_level = mean_total;

      std::vector<time::tick> critical{window_start};
      for (const stock_series *series : items) {
        for (const stock_point &point : series->points) {
          if (point.time > window_start && point.time < window_end) {
            critical.push_back(point.time);
          }
        }
      }
      std::sort(critical.begin(), critical.end());
      critical.erase(std::unique(critical.begin(), critical.end()),
                     critical.end());
      std::int64_t max_level = 0;
      for (const time::tick at : critical) {
        std::int64_t total = 0;
        for (const stock_series *series : items) {
          total += level_at(*series, at);
        }
        max_level = std::max(max_level, total);
      }
      kpi.max_level = max_level;
    }
    kpi.mean_wait = 0.0;
    report.buffers.push_back(std::move(kpi));
  }

  // Mean WIP approximation: area under the concurrent in-process curve
  // (started-not-finished step intervals), per elapsed tick.
  if (elapsed_d > 0.0) {
    std::int64_t area = 0;
    for (const cycle_record &cycle : events.cycles) {
      const time::tick start = std::max(cycle.start, window_start);
      const time::tick end = std::min(cycle.finish, window_end);
      if (start < end) {
        area += end - start;
      }
    }
    for (const open_cycle &open : events.open_cycles) {
      const time::tick start = std::max(open.start, window_start);
      const time::tick end = window_end; // still busy at the window end
      if (start < end) {
        area += end - start;
      }
    }
    report.mean_wip = static_cast<double>(area) / elapsed_d;
  }
  return report;
}

// ---------------------------------------------------------------------------
// Factory-def synthesis (see file header for rules and limits).
// ---------------------------------------------------------------------------

struct synth_result {
  world_spec spec;
  std::vector<std::pair<block_index, calendar>> calendars;
  std::vector<std::pair<resource_id, block_index>> resource_blocks;
};

[[nodiscard]] synth_result build_synth_world(const factory_def &model,
                                             const scenario &scen,
                                             std::uint64_t seed) {
  synth_result out;
  world_spec &spec = out.spec;

  const auto intern = [&](std::string_view name) -> item_index {
    for (std::size_t i = 0; i < spec.item_names.size(); ++i) {
      if (spec.item_names[i] == name) {
        return static_cast<item_index>(i);
      }
    }
    const auto index = static_cast<item_index>(spec.item_names.size());
    spec.item_names.emplace_back(name);
    return index;
  };
  const auto find_buffer = [&](const std::string &id)
      -> std::optional<buffer_index> {
    for (std::size_t i = 0; i < model.buffers.size(); ++i) {
      if (model.buffers[i].id.str() == id) {
        return static_cast<buffer_index>(i);
      }
    }
    return std::nullopt;
  };
  const auto gate_unlimited = [] {
    return daily_gate_spec{static_cast<double>(kUnlimited), kUnlimited};
  };

  // Items: factory order first, then everything referenced later.
  for (const item_def &item : model.items) {
    (void)intern(item.id.str());
  }
  for (const routing_def &routing : model.routings) {
    (void)intern(routing.product.str());
    for (const step_def &step : routing.steps) {
      for (const bom_line &line : step.consumes) {
        (void)intern(line.item.str());
      }
      for (const bom_line &line : step.produces) {
        (void)intern(line.item.str());
      }
    }
  }

  // Buffers aligned with factory order.
  std::vector<item_index> buffer_items(model.buffers.size(),
                                       invalid_item_index);
  std::vector<std::optional<block_index>> buffer_owner(
      model.buffers.size(), std::nullopt);
  for (std::size_t i = 0; i < model.buffers.size(); ++i) {
    const buffer_def &def = model.buffers[i];
    item_index item = invalid_item_index;
    if (def.restricted_to.has_value()) {
      item = intern(def.restricted_to.value().str());
    } else {
      for (const buffer_level &level : scen.init_state.buffers) {
        if (level.buffer == def.id) {
          item = intern(level.item.str());
          break;
        }
      }
    }
    buffer_items[i] = item;
    std::int64_t initial = 0;
    if (item != invalid_item_index) {
      for (const buffer_level &level : scen.init_state.buffers) {
        if (level.buffer == def.id &&
            level.item.str() == spec.item_names[item]) {
          initial += level.quantity;
        }
      }
    }
    spec.buffers.push_back(buffer_world_spec{
        .block = invalid_block_index,
        .buffer_id = def.id.str(),
        .item = item,
        .capacity = def.capacity,
        .initial_level = initial,
        .explicit_buffer = false,
    });
  }

  std::vector<std::string> used_block_ids;
  const auto unique_block_id = [&](std::string base) {
    if (base.empty()) {
      base = "block";
    }
    std::string candidate = base;
    for (std::size_t suffix = 2;; ++suffix) {
      bool clash = false;
      for (const std::string &used : used_block_ids) {
        if (used == candidate) {
          clash = true;
          break;
        }
      }
      if (!clash) {
        break;
      }
      candidate = base + "-" + std::to_string(suffix);
    }
    used_block_ids.push_back(candidate);
    return candidate;
  };
  const auto add_block = [&](const std::string &id) -> block_index {
    const auto index = static_cast<block_index>(spec.blocks.size());
    spec.block_ids.push_back(id);
    spec.blocks.push_back(block_world_spec{
        .index = index,
        .id = id,
        .name = id,
        .daily_gate = gate_unlimited(),
    });
    return index;
  };
  const auto claim_buffer = [&](std::optional<buffer_index> buffer,
                                block_index owner) {
    if (buffer.has_value() && buffer.value() < buffer_owner.size() &&
        !buffer_owner[buffer.value()].has_value()) {
      buffer_owner[buffer.value()] = owner;
    }
  };

  // Processor blocks, one per routing step.
  for (const routing_def &routing : model.routings) {
    for (const step_def &step : routing.steps) {
      std::string base = step.id.str();
      constexpr std::string_view step_suffix = "/step";
      if (base.size() > step_suffix.size() &&
          base.substr(base.size() - step_suffix.size()) == step_suffix) {
        base = base.substr(0, base.size() - step_suffix.size());
      }
      const std::string block_id = unique_block_id(base);
      const block_index block = add_block(block_id);
      const auto input_buffer = find_buffer(step.input_buffer.str());
      const auto output_buffer = find_buffer(step.output_buffer.str());
      claim_buffer(input_buffer, block);
      claim_buffer(output_buffer, block);

      item_index input_item = invalid_item_index;
      if (!step.consumes.empty()) {
        input_item = intern(step.consumes.front().item.str());
      } else if (input_buffer.has_value()) {
        input_item = buffer_items[input_buffer.value()];
      }
      item_index output_item = invalid_item_index;
      if (!step.produces.empty()) {
        output_item = intern(step.produces.front().item.str());
      } else if (output_buffer.has_value()) {
        output_item = buffer_items[output_buffer.value()];
      }

      const std::int64_t processing =
          rng::for_stream(seed, block, stream_kind::process_time)
              .sample_duration_days(step.process_time);
      std::int32_t scrap_bp = 0;
      if (std::isfinite(step.yield)) {
        const long long rounded =
            std::llround((1.0 - step.yield) * 10000.0);
        scrap_bp = static_cast<std::int32_t>(
            std::clamp<long long>(rounded, 0, 10000));
      }
      spec.blocks[block].processor = processor_world_spec{
          .block = block,
          .input_item = input_item,
          .output_item = output_item,
          .processing_days = processing,
          .scrap_basis_points = scrap_bp,
          .yield_fraction = step.yield,
          .input_buffer = input_buffer.value_or(invalid_buffer_index),
          .output_buffer = output_buffer.value_or(invalid_buffer_index),
      };
      if (!step.eligible_resources.empty()) {
        const resource_id &resource = step.eligible_resources.front();
        out.resource_blocks.emplace_back(resource, block);
        for (const resource_def &def : model.resources) {
          if (def.id == resource && def.calendar.has_value()) {
            out.calendars.emplace_back(block, def.calendar.value());
          }
        }
      }
    }
  }

  // Sink behaviour for finished goods, then order products.
  std::vector<item_index> sink_items;
  const auto note_sink_item = [&](item_index item) {
    if (item != invalid_item_index &&
        std::find(sink_items.begin(), sink_items.end(), item) ==
            sink_items.end()) {
      sink_items.push_back(item);
    }
  };
  for (const item_def &item : model.items) {
    if (item.is_finished_good) {
      note_sink_item(intern(item.id.str()));
    }
  }
  for (const order_release &order : scen.orders) {
    note_sink_item(intern(order.product.str()));
  }
  for (const item_index item : sink_items) {
    bool attached = false;
    for (block_world_spec &block : spec.blocks) {
      if (block.processor.has_value() &&
          block.processor->output_item == item && !block.sink.has_value()) {
        block.sink = sink_world_spec{.block = block.index,
                                     .item = item,
                                     .quantity_per_cycle = kUnlimited};
        attached = true;
        break;
      }
    }
    if (!attached) {
      const std::string &name = spec.item_names[item];
      const block_index block = add_block(unique_block_id("sink-" + name));
      spec.blocks[block].sink = sink_world_spec{.block = block,
                                                .item = item,
                                                .quantity_per_cycle = kUnlimited};
      for (std::size_t i = 0; i < model.buffers.size(); ++i) {
        if (!buffer_owner[i].has_value() && buffer_items[i] == item) {
          buffer_owner[i] = block;
        }
      }
    }
  }

  // Any still-unclaimed buffers belong to one catch-all block so
  // transports into/out of them have an owner.
  bool any_unclaimed = false;
  for (const auto &owner : buffer_owner) {
    any_unclaimed = any_unclaimed || !owner.has_value();
  }
  if (any_unclaimed && !model.buffers.empty()) {
    const block_index block = add_block(unique_block_id("buffers"));
    for (std::size_t i = 0; i < buffer_owner.size(); ++i) {
      if (!buffer_owner[i].has_value()) {
        buffer_owner[i] = block;
      }
    }
  }

  for (std::size_t i = 0; i < spec.buffers.size(); ++i) {
    if (buffer_owner[i].has_value()) {
      spec.buffers[i].block = buffer_owner[i].value();
      spec.blocks[buffer_owner[i].value()].buffers.push_back(
          static_cast<buffer_index>(i));
    }
  }

  // Transports become pending queues in factory order.
  for (std::size_t i = 0; i < model.transports.size(); ++i) {
    const transport_def &transport = model.transports[i];
    const auto from_buffer = find_buffer(transport.from.str());
    const auto to_buffer = find_buffer(transport.to.str());
    if (!from_buffer.has_value() || !to_buffer.has_value()) {
      continue;
    }
    if (!buffer_owner[from_buffer.value()].has_value() ||
        !buffer_owner[to_buffer.value()].has_value()) {
      continue;
    }
    item_index item = buffer_items[to_buffer.value()];
    if (item == invalid_item_index) {
      item = buffer_items[from_buffer.value()];
    }
    const std::int64_t delay =
        rng::for_stream(seed, i, stream_kind::travel_time)
            .sample_duration_days(transport.travel_time);
    spec.pending_queues.push_back(pending_queue_spec{
        .connection_id = "transport-" + std::to_string(i),
        .from_block = buffer_owner[from_buffer.value()].value(),
        .to_block = buffer_owner[to_buffer.value()].value(),
        .item = item,
        .from_buffer = from_buffer.value(),
        .to_buffer = to_buffer.value(),
        .delay_days = delay,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// simulation::impl
// ---------------------------------------------------------------------------

struct simulation_impl_repair {
  resource_id resource;
  std::optional<block_index> block;
  time::tick restore_day{0};
};

} // namespace

struct simulation::impl {
  // Owned model data; the impl object never moves after construction
  // (held by unique_ptr), so runtime_world spec/factory pointers into
  // these members stay valid.
  std::optional<engine::compiled_schematic> bundle_;
  factory_def model_;
  scenario scen_;
  engine::world_spec synth_;
  std::vector<std::pair<engine::block_index, calendar>> synth_calendars_;
  std::vector<std::pair<resource_id, engine::block_index>> resource_blocks_;
  bool bundle_path_{false};
  bool invalid_{false};
  std::vector<diagnostic> invalid_diags_;
  run_options opts_;
  std::uint64_t seed_{1};
  time::tick horizon_{0};
  time::tick warmup_{0};
  policy_config policy_;
  engine::recorder recorder_;
  std::optional<engine::runtime_world> world_;
  std::optional<sim::kernel::kernel> kern_;
  bool kernel_finished_{false};
  std::vector<snapshot> snapshots_;
  std::vector<scheduled_command> scheduled_;
  std::size_t scheduled_idx_{0};
  std::vector<command> deferred_;
  std::vector<simulation_impl_repair> repairs_;
  std::optional<run_report> cached_;

  impl(const factory_def &model, const scenario &scen,
       const run_options &opts)
      : model_(model), scen_(scen), opts_(opts),
        recorder_(engine::recorder_options{opts.keep_log, opts.sink}) {
    seed_ = scen_.seed;
    horizon_ = scen_.horizon;
    warmup_ = scen_.warmup;
    policy_ = scen_.policy;
    scheduled_ = scen_.scheduled_commands;
    std::stable_sort(scheduled_.begin(), scheduled_.end(),
                     [](const scheduled_command &a,
                        const scheduled_command &b) { return a.at < b.at; });
    invalid_diags_ = validate(model_, scen_);
    invalid_ = has_errors(invalid_diags_);
    if (!invalid_) {
      synth_result built = build_synth_world(model_, scen_, seed_);
      synth_ = std::move(built.spec);
      synth_calendars_ = std::move(built.calendars);
      resource_blocks_ = std::move(built.resource_blocks);
    }
    world_.emplace(synth_, model_, seed_);
    for (const auto &[block, cal] : synth_calendars_) {
      world_->set_calendar(block, cal);
    }
    sim::kernel::kernel_config config;
    config.end_time = invalid_ || horizon_ <= 0 ? std::max<time::tick>(1, horizon_)
                                                 : horizon_;
    config.queue_reserve = synth_.blocks.size() * 4 + 16;
    kern_.emplace(config);
    (void)engine::install_blocks(*kern_, *world_, &recorder_);
    if (!invalid_) {
      seed_orders();
    }
  }

  impl(engine::compiled_schematic bundle, const run_options &opts)
      : bundle_(std::move(bundle)), opts_(opts),
        recorder_(engine::recorder_options{opts.keep_log, opts.sink}) {
    bundle_path_ = true;
    seed_ = bundle_->scenario.seed;
    horizon_ = bundle_->scenario.horizon;
    warmup_ = bundle_->scenario.warmup;
    policy_ = bundle_->scenario.policy;
    scheduled_ = bundle_->scenario.scheduled_commands;
    std::stable_sort(scheduled_.begin(), scheduled_.end(),
                     [](const scheduled_command &a,
                        const scheduled_command &b) { return a.at < b.at; });
    invalid_diags_ = validate(bundle_->factory, bundle_->scenario);
    invalid_ = has_errors(invalid_diags_);
    world_.emplace(*bundle_);
    // Suffix-convention resource -> block mapping (calendar mapping is
    // already handled inside runtime_world for "<block>/resource").
    for (const resource_def &resource : bundle_->factory.resources) {
      if (auto block = block_for_resource_name(resource.id.str());
          block.has_value()) {
        resource_blocks_.emplace_back(resource.id, block.value());
      }
    }
    sim::kernel::kernel_config config;
    config.end_time = invalid_ || horizon_ <= 0 ? std::max<time::tick>(1, horizon_)
                                                 : horizon_;
    config.queue_reserve = bundle_->world.blocks.size() * 4 + 16;
    kern_.emplace(config);
    (void)engine::install_blocks(*kern_, *world_, &recorder_);
    if (!invalid_) {
      seed_orders();
    }
  }

  [[nodiscard]] const factory_def &factory_ref() const {
    return bundle_path_ ? bundle_->factory : model_;
  }
  [[nodiscard]] const scenario &scenario_ref() const {
    return bundle_path_ ? bundle_->scenario : scen_;
  }
  [[nodiscard]] time::tick now() const {
    return kern_.has_value() ? static_cast<time::tick>(kern_->now()) : 0;
  }
  [[nodiscard]] bool kernel_done() const {
    return kern_.has_value() && kern_->done();
  }
  [[nodiscard]] bool finished() const {
    return invalid_ || cached_.has_value() || kernel_done() ||
           now() >= horizon_;
  }

  [[nodiscard]] std::optional<block_index>
  block_for_resource_name(const std::string &resource_id_str) const {
    if (!world_.has_value() || world_->spec == nullptr) {
      return std::nullopt;
    }
    constexpr std::string_view suffix = "/resource";
    if (resource_id_str.size() > suffix.size() &&
        resource_id_str.substr(resource_id_str.size() - suffix.size()) ==
            suffix) {
      const std::string prefix =
          resource_id_str.substr(0, resource_id_str.size() - suffix.size());
      if (auto block = world_->spec->find_block(prefix);
          block.has_value()) {
        return block;
      }
    }
    return world_->spec->find_block(resource_id_str);
  }

  [[nodiscard]] std::optional<block_index>
  block_for_resource(const resource_id &resource) const {
    for (const auto &[mapped, block] : resource_blocks_) {
      if (mapped == resource) {
        return block;
      }
    }
    return block_for_resource_name(resource.str());
  }

  void seed_orders() {
    if (!world_.has_value()) {
      return;
    }
    for (const order_release &order : scenario_ref().orders) {
      try {
        world_->add_order(order);
      } catch (const std::exception &) {
        // Unknown item / bad quantity: the order can never be sunk by
        // this world; skip it deterministically (see synth limits).
      }
    }
  }

  void emit_manual(log_payload payload, time::tick at) {
    log_record record{};
    record.time = at;
    record.paylod = std::move(payload);
    recorder_.on_record(record);
  }

  void cancel_order_impl(const order_id &order, time::tick at) {
    if (!world_.has_value()) {
      return;
    }
    for (engine::runtime_order &candidate : world_->orders) {
      if (candidate.id == order && candidate.open()) {
        candidate.remaining = 0;
        candidate.released = true; // suppress any later release
        emit_manual(order_cancelled{order}, at);
        return;
      }
    }
  }

  void apply_breakdown(const force_breakdown &cmd, time::tick day) {
    emit_manual(resource_failed{cmd.resource}, day);
    if (cmd.repair_time <= 0) {
      emit_manual(resource_repaired{cmd.resource}, day);
      return;
    }
    std::optional<block_index> block = block_for_resource(cmd.resource);
    if (block.has_value() && world_.has_value()) {
      world_->set_on_shift(block.value(), false);
    }
    repairs_.push_back(simulation_impl_repair{
        cmd.resource, block, day + static_cast<time::tick>(cmd.repair_time)});
  }

  // Day-start application. Release orders are seeded with
  // released=false so the sink block emits order_released during the
  // day's sink pull (today, at `day`) and can complete same-day.
  void apply_command_at_day(const command &cmd, time::tick day) {
    std::visit(
        [this, day](const auto &value) {
          using value_t = std::decay_t<decltype(value)>;
          if constexpr (std::is_same_v<value_t, release_order>) {
            if (world_.has_value() && value.order.quantity >= 0) {
              order_release release = value.order;
              release.release_at = day;
              try {
                world_->add_order(release);
              } catch (const std::exception &) {
              }
            }
          } else if constexpr (std::is_same_v<value_t, cancel_order>) {
            cancel_order_impl(value.order, day);
          } else if constexpr (std::is_same_v<value_t,
                                              set_resource_online>) {
            if (world_.has_value()) {
              if (auto block = block_for_resource(value.source);
                  block.has_value()) {
                world_->set_on_shift(block.value(), value.online);
              }
            }
          } else if constexpr (std::is_same_v<value_t, force_breakdown>) {
            apply_breakdown(value, day);
          } else { // change_policy
            policy_ = value.policy;
          }
        },
        cmd);
  }

  void apply_day_start(time::tick day) {
    // Repairs restoring earlier breakdowns first.
    std::vector<simulation_impl_repair> still_open;
    for (simulation_impl_repair &repair : repairs_) {
      if (repair.restore_day <= day) {
        if (repair.block.has_value() && world_.has_value()) {
          world_->set_on_shift(repair.block.value(), true);
        }
        emit_manual(resource_repaired{repair.resource}, day);
      } else {
        still_open.push_back(std::move(repair));
      }
    }
    repairs_ = std::move(still_open);

    while (scheduled_idx_ < scheduled_.size() &&
           scheduled_[scheduled_idx_].at <= day) {
      const command cmd = scheduled_[scheduled_idx_].cmd;
      ++scheduled_idx_;
      apply_command_at_day(cmd, day);
    }
    std::vector<command> queued;
    queued.swap(deferred_);
    for (const command &cmd : queued) {
      apply_command_at_day(cmd, day);
    }
  }

  [[nodiscard]] bool snapshot_due(time::tick day) const {
    if (opts_.snapshot_interval <= 0) {
      return false;
    }
    if (opts_.snapshot_interval == 1) {
      return true;
    }
    return day % opts_.snapshot_interval == 0;
  }

  void drive_to(time::tick target) {
    if (invalid_ || cached_.has_value() || !kern_.has_value()) {
      return;
    }
    target = std::min(target, horizon_);
    while (!kernel_done() && now() < target) {
      const time::tick day = now() + 1;
      if (day > target) {
        break;
      }
      apply_day_start(day);
      kern_->run_until(day);
      if (snapshot_due(day)) {
        snapshots_.push_back(snap());
      }
      if (kernel_done()) {
        break;
      }
    }
  }

  [[nodiscard]] snapshot snap() const {
    snapshot result;
    result.time = now();
    result.last_seq = recorder_.next_seq() == 0 ? 0 : recorder_.next_seq() - 1;

    if (world_.has_value() && world_->spec != nullptr) {
      const engine::world_spec *spec = world_->spec;
      for (std::size_t i = 0; i < spec->buffers.size(); ++i) {
        const engine::buffer_world_spec &buffer = spec->buffers[i];
        buffer_state state;
        state.buffer = buffer_id{buffer.buffer_id};
        state.item = buffer.item != engine::invalid_item_index &&
                             buffer.item < spec->item_names.size()
                         ? item_id{spec->item_names[buffer.item]}
                         : item_id{""};
        state.quantity =
            world_->buffer_level(static_cast<engine::buffer_index>(i));
        result.buffers.push_back(std::move(state));
      }
    }

    for (const resource_def &resource : factory_ref().resources) {
      resource_state state;
      state.resource = resource.id;
      state.status = resource_status::idle;
      for (const engine::open_cycle &open : recorder_.open_cycles()) {
        if (open.resource == resource.id) {
          state.status = resource_status::busy;
          state.current_job = open.job;
          break;
        }
      }
      if (state.status == resource_status::idle) {
        for (const engine::open_down &open : recorder_.open_downs()) {
          if (open.resource == resource.id &&
              open.kind == engine::down_kind::failed) {
            state.status = resource_status::down;
            break;
          }
        }
      }
      if (state.status == resource_status::idle && world_.has_value()) {
        if (auto block = block_for_resource(resource.id);
            block.has_value() &&
            !world_->is_on_shift(block.value(), now())) {
          state.status = resource_status::off_shift;
        }
      }
      result.resources.push_back(std::move(state));
    }

    // Queued-unit job states: `order` is the World's recorded push
    // order ("push-<item>" for source-created jobs, empty otherwise).
    // `next_step` is the routed processor step when determinable: the
    // step (by "<block>/step" id or by input-buffer match) of the
    // owning block's processor when it consumes this item, else of
    // the first block in spec order whose processor consumes it;
    // empty when no routed step can be determined.
    const auto push_unit_job = [&](const engine::runtime_unit &unit,
                                   const buffer_id &location,
                                   std::optional<engine::block_index> owner) {
      job_state job;
      job.job = engine::runtime_world::make_job_id(unit.job_number);
      if (world_.has_value()) {
        job.order = world_->job_order(unit.job_number);
      }
      if (world_.has_value() && world_->spec != nullptr) {
        const engine::world_spec *spec = world_->spec;
        const auto step_for_block =
            [&](engine::block_index block) -> std::optional<step_id> {
          if (block >= spec->blocks.size()) {
            return std::nullopt;
          }
          const engine::block_world_spec &bspec = spec->blocks[block];
          if (!bspec.processor.has_value() ||
              bspec.processor->input_item != unit.item) {
            return std::nullopt;
          }
          std::optional<buffer_id> input_buffer;
          if (bspec.processor->input_buffer < spec->buffers.size()) {
            input_buffer = buffer_id{
                spec->buffers[bspec.processor->input_buffer].buffer_id};
          }
          for (const routing_def &routing : factory_ref().routings) {
            for (const step_def &step : routing.steps) {
              if (step.id.str() == bspec.id + "/step" ||
                  (input_buffer.has_value() &&
                   step.input_buffer == input_buffer.value())) {
                return step.id;
              }
            }
          }
          return std::nullopt;
        };
        std::optional<step_id> next_step;
        if (owner.has_value()) {
          next_step = step_for_block(owner.value());
        }
        for (std::size_t block = 0;
             !next_step.has_value() && block < spec->blocks.size(); ++block) {
          next_step = step_for_block(static_cast<engine::block_index>(block));
        }
        if (next_step.has_value()) {
          job.next_step = next_step.value();
        }
      }
      job.location = location;
      job.quantity = 1;
      result.jobs.push_back(std::move(job));
    };
    if (world_.has_value() && world_->spec != nullptr) {
      const engine::world_spec *spec = world_->spec;
      for (std::size_t i = 0; i < world_->buffers.size() &&
                              i < spec->buffers.size();
           ++i) {
        for (const engine::runtime_unit &unit : world_->buffers[i].units) {
          if (unit.job_number != 0) {
            push_unit_job(unit, buffer_id{spec->buffers[i].buffer_id},
                          spec->buffers[i].block);
          }
        }
      }
      for (std::size_t block = 0; block < world_->pending_by_block.size();
           ++block) {
        const std::string location =
            block < spec->blocks.size()
                ? spec->blocks[block].id + "/pending"
                : std::string{"pending"};
        for (const engine::runtime_unit &unit :
             world_->pending_by_block[block]) {
          if (unit.job_number != 0) {
            push_unit_job(unit, buffer_id{location},
                          static_cast<engine::block_index>(block));
          }
        }
      }
      for (const engine::in_flight_batch &batch : world_->in_flights) {
        const std::string location =
            batch.to_buffer < spec->buffers.size()
                ? spec->buffers[batch.to_buffer].buffer_id
                : std::string{""};
        const std::optional<engine::block_index> owner =
            batch.to_buffer < spec->buffers.size()
                ? std::optional<engine::block_index>{
                      spec->buffers[batch.to_buffer].block}
                : std::nullopt;
        for (const engine::runtime_unit &unit : batch.units) {
          if (unit.job_number != 0) {
            push_unit_job(unit, buffer_id{location}, owner);
          }
        }
      }
    }
    // In-process jobs (started, not finished), located at their step's
    // input buffer. Unassigned queued units (job_number 0) and jobs
    // whose numbers only the adapters know are omitted; their stock
    // still appears in buffer quantities above.
    for (const engine::open_cycle &open : recorder_.open_cycles()) {
      job_state job;
      job.job = open.job;
      job.next_step = open.step;
      if (world_.has_value()) {
        const std::string &job_text = open.job.str();
        if (job_text.rfind("job-", 0) == 0) {
          try {
            job.order = world_->job_order(
                std::stoull(job_text.substr(4)));
          } catch (const std::exception &) {
            // Non-numeric job suffix: no recorded push order.
          }
        }
      }
      for (const routing_def &routing : factory_ref().routings) {
        for (const step_def &step : routing.steps) {
          if (step.id == open.step) {
            job.location = step.input_buffer;
          }
        }
      }
      job.quantity = 1;
      result.jobs.push_back(std::move(job));
    }
    return result;
  }

  [[nodiscard]] run_report finish_report() {
    if (cached_.has_value()) {
      return *cached_;
    }
    run_report report;
    report.meta.schema_version = factory_ref().schema_version;
    report.meta.library_version = std::string{k_library_version};
    report.meta.model_hash = hash_of(factory_ref());
    report.meta.scenario_hash = hash_of(scenario_ref());
    report.meta.seed = seed_;
    report.meta.end_time = horizon_;
    report.kpis.window_start = warmup_;
    report.kpis.window_end = horizon_;
    if (invalid_) {
      report.meta.status = run_status::invalid_input;
      report.diagnostics = invalid_diags_;
      cached_ = report;
      return report;
    }
    report.meta.status = run_status::completed;

    drive_to(horizon_);
    report.meta.events_processed = recorder_.next_seq();
    const bool want_final = opts_.snapshot_interval <= 0 || snapshots_.empty() ||
                            snapshots_.back().time != now();
    if (want_final) {
      snapshots_.push_back(snap());
    }
    if (kern_.has_value() && !kernel_finished_) {
      kernel_finished_ = true;
      (void)kern_->finish();
    }
    if (opts_.compute_kpis) {
      report.kpis = compute_kpis_impl(factory_ref(),
                                      events_from_recorder(recorder_), warmup_,
                                      horizon_);
    }
    report.log = opts_.keep_log ? recorder_.log()
                                : std::vector<log_record>{};
    report.snapshots = snapshots_;
    report.diagnostics = {};
    cached_ = report;
    recorder_.clear_cycle_data();
    return report;
  }
};

namespace {

[[nodiscard]] run_report invalid_report(const factory_def &model,
                                        const scenario &scen,
                                        std::vector<diagnostic> diags) {
  run_report report;
  report.meta.schema_version = model.schema_version;
  report.meta.library_version = std::string{k_library_version};
  report.meta.model_hash = hash_of(model);
  report.meta.scenario_hash = hash_of(scen);
  report.meta.seed = scen.seed;
  report.meta.end_time = scen.horizon;
  report.meta.events_processed = 0;
  report.meta.status = run_status::invalid_input;
  report.kpis.window_start = scen.warmup;
  report.kpis.window_end = scen.horizon;
  report.diagnostics = std::move(diags);
  return report;
}

} // namespace

std::vector<diagnostic> validate(const factory_def &model) {
  return validate_factory(model);
}

std::vector<diagnostic> validate(const factory_def &model,
                                 const scenario &s) {
  std::vector<diagnostic> diags = validate_factory(model);
  if (s.horizon <= 0) {
    add_diag(diags, severity::error, "$.horizon",
             "horizon must be greater than 0");
  }
  if (s.warmup < 0) {
    add_diag(diags, severity::error, "$.warmup",
             "warmup must not be negative");
  } else if (s.horizon > 0 && s.warmup >= s.horizon) {
    add_diag(diags, severity::error, "$.warmup",
             "warmup must be less than horizon");
  }
  return diags;
}

bool has_errors(std::span<const diagnostic> diagnostics) {
  for (const diagnostic &diag : diagnostics) {
    if (diag.sev == severity::error) {
      return true;
    }
  }
  return false;
}

run_report run(const factory_def &model, const scenario &s,
               const run_options &opts) {
  std::vector<diagnostic> diags = validate(model, s);
  if (has_errors(diags)) {
    return invalid_report(model, s, std::move(diags));
  }
  run_options effective = opts;
  if (effective.snapshot_interval == 0) {
    effective.snapshot_interval = 1; // run() default: daily snapshots
  }
  simulation sim(model, s, effective);
  return sim.finish();
}

std::vector<run_report> run_replications(const factory_def &model,
                                         const scenario &s,
                                         const replication_options &opts) {
  std::vector<run_report> results;
  if (opts.replications <= 0) {
    return results;
  }
  results.reserve(static_cast<std::size_t>(opts.replications));
  for (int i = 0; i < opts.replications; ++i) {
    scenario replica = s;
    replica.seed = opts.base_seed + static_cast<std::uint64_t>(i);
    // Sequential by contract; opts.threads is ignored.
    results.push_back(run(model, replica, opts.run));
  }
  return results;
}

kpi_report compute_kpis(const factory_def &model,
                        std::span<const log_record> log,
                        time::tick window_start, time::tick window_end) {
  return compute_kpis_impl(model, events_from_log(log), window_start,
                           window_end);
}

simulation::simulation(const factory_def &model, const scenario &s,
                       const run_options &opts)
    : _impl(std::make_unique<impl>(model, s, opts)) {}

simulation::simulation(const engine::compiled_schematic &bundle,
                       const run_options &opts)
    : _impl(std::make_unique<impl>(bundle, opts)) {}

simulation::~simulation() = default;

simulation::simulation(simulation &&) noexcept = default;
simulation &simulation::operator=(simulation &&) noexcept = default;

time::tick simulation::now() const { return _impl ? _impl->now() : 0; }

bool simulation::finished() const {
  return !_impl || _impl->finished();
}

bool simulation::step() {
  if (!_impl || _impl->invalid_ || _impl->cached_.has_value() ||
      !_impl->kern_.has_value() || _impl->kernel_done()) {
    return false;
  }
  return _impl->kern_->step();
}

void simulation::run_until(time::tick t) {
  if (_impl) {
    _impl->drive_to(t);
  }
}

void simulation::run_to_end() {
  if (_impl) {
    _impl->drive_to(_impl->horizon_);
  }
}

void simulation::inject(const command &cmd) {
  if (!_impl || _impl->invalid_ || _impl->cached_.has_value()) {
    return;
  }
  impl &state = *_impl;
  std::visit(
      [&state](const auto &value) {
        using value_t = std::decay_t<decltype(value)>;
        if constexpr (std::is_same_v<value_t, release_order>) {
          if (!state.world_.has_value() || value.order.quantity < 0) {
            return;
          }
          try {
            state.world_->add_order(value.order);
          } catch (const std::exception &) {
            return; // unknown product: cannot enter the sink pool
          }
          state.world_->orders.back().released = true;
          state.emit_manual(
              order_released{value.order.id, value.order.product,
                             value.order.quantity},
              state.now());
        } else if constexpr (std::is_same_v<value_t, cancel_order>) {
          state.cancel_order_impl(value.order, state.now());
        } else {
          state.deferred_.push_back(
              command{value_t{value}});
        }
      },
      cmd);
}

std::vector<log_record> simulation::drain_log() {
  return _impl ? _impl->recorder_.drain_log()
                           : std::vector<log_record>{};
}

snapshot simulation::snap() const {
  return _impl ? _impl->snap() : snapshot{};
}

run_report simulation::finish() {
  if (!_impl) {
    return {};
  }
  return _impl->finish_report();
}

} // namespace factory
