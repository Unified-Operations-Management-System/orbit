#include <api/serialize.hpp>

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <sstream>
#include <string>
#include <type_traits>

namespace factory {

namespace {

template <class> inline constexpr bool unsupported_event = false;

std::string json_escape(std::string_view value) {
  std::ostringstream output;
  for (const unsigned char character : value) {
    switch (character) {
    case '"':
      output << "\\\"";
      break;
    case '\\':
      output << "\\\\";
      break;
    case '\b':
      output << "\\b";
      break;
    case '\f':
      output << "\\f";
      break;
    case '\n':
      output << "\\n";
      break;
    case '\r':
      output << "\\r";
      break;
    case '\t':
      output << "\\t";
      break;
    default:
      if (character < 0x20) {
        output << "\\u00" << std::hex << std::setw(2) << std::setfill('0')
               << static_cast<unsigned int>(character) << std::dec;
      } else {
        output << static_cast<char>(character);
      }
    }
  }
  return output.str();
}

void append_string(std::ostream &output, std::string_view value) {
  output << '"' << json_escape(value) << '"';
}

[[nodiscard]] std::string_view
status_string(resource_status status) noexcept {
  switch (status) {
  case resource_status::idle:
    return "idle";
  case resource_status::busy:
    return "busy";
  case resource_status::down:
    return "down";
  case resource_status::off_shift:
    return "off_shift";
  }
  return "idle";
}

// The day_snapshot payload object, shared by the NDJSON event rendering
// and to_json(snapshot). Keys are exactly {buffers, resources, jobs};
// resources[].current_job is always present (string or null).
void append_snapshot_payload(
    std::ostream &output, const std::vector<buffer_state> &buffers,
    const std::vector<resource_state> &resources,
    const std::vector<job_state> &jobs) {
  output << "{\"buffers\":[";
  bool first = true;
  for (const buffer_state &buffer : buffers) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"buffer\":";
    append_string(output, buffer.buffer.str());
    output << ",\"item\":";
    append_string(output, buffer.item.str());
    output << ",\"quantity\":" << buffer.quantity << '}';
  }
  output << "],\"resources\":[";
  first = true;
  for (const resource_state &resource : resources) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"resource\":";
    append_string(output, resource.resource.str());
    output << ",\"status\":";
    append_string(output, status_string(resource.status));
    output << ",\"current_job\":";
    if (resource.current_job.has_value()) {
      append_string(output, resource.current_job.value().str());
    } else {
      output << "null";
    }
    output << '}';
  }
  output << "],\"jobs\":[";
  first = true;
  for (const job_state &job : jobs) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"job\":";
    append_string(output, job.job.str());
    output << ",\"order\":";
    append_string(output, job.order.str());
    output << ",\"next_step\":";
    append_string(output, job.next_step.str());
    output << ",\"location\":";
    append_string(output, job.location.str());
    output << ",\"quantity\":" << job.quantity << '}';
  }
  output << "]}";
}

void append_number(std::ostream &output, double value) {
  // KPI doubles are finite by construction; never emit a non-JSON token
  // (inf/nan) if a hand-built report violates that.
  output << (std::isfinite(value) ? value : 0.0);
}

// The run_summary payload object (see serialize.hpp for the pinned
// exact keys). Nested arrays mirror append_snapshot_payload's style.
void append_run_summary_payload(std::ostream &output,
                                const kpi_report &kpis,
                                const run_metadata &meta) {
  output << "{\"kpis\":{\"windowStart\":" << kpis.window_start
         << ",\"windowEnd\":" << kpis.window_end << ",\"products\":[";
  bool first = true;
  for (const product_kpi &product : kpis.products) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"product\":";
    append_string(output, product.product.str());
    output << ",\"completed\":" << product.completed
           << ",\"throughputPerTick\":";
    append_number(output, product.throughput_per_tick);
    output << ",\"meanCycleTime\":";
    append_number(output, product.mean_cycle_time);
    output << ",\"p95CycleTime\":";
    append_number(output, product.p95_cycle_time);
    output << '}';
  }
  output << "],\"resources\":[";
  first = true;
  for (const resource_kpi &resource : kpis.resources) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"resource\":";
    append_string(output, resource.resource.str());
    output << ",\"utilization\":";
    append_number(output, resource.utilization);
    output << ",\"downtimeFraction\":";
    append_number(output, resource.downtime_fraction);
    output << ",\"jobsProcessed\":" << resource.jobs_processed << '}';
  }
  output << "],\"buffers\":[";
  first = true;
  for (const buffer_kpi &buffer : kpis.buffers) {
    if (!first) {
      output << ',';
    }
    first = false;
    output << "{\"buffer\":";
    append_string(output, buffer.buffer.str());
    output << ",\"meanLevel\":";
    append_number(output, buffer.mean_level);
    output << ",\"maxLevel\":" << buffer.max_level << ",\"meanWait\":";
    append_number(output, buffer.mean_wait);
    output << '}';
  }
  output << "],\"meanWip\":";
  append_number(output, kpis.mean_wip);
  output << ",\"ordersCompleted\":" << kpis.orders_completed
         << ",\"ordersLate\":" << kpis.orders_late
         << ",\"stockoutEvents\":" << kpis.stockout_events << "},\"meta\":{";
  output << "\"seed\":" << meta.seed
         << ",\"horizonDays\":" << meta.end_time
         << ",\"warmupDays\":" << kpis.window_start
         << ",\"eventsProcessed\":" << meta.events_processed
         << ",\"modelHash\":";
  append_string(output, meta.model_hash);
  output << ",\"scenarioHash\":";
  append_string(output, meta.scenario_hash);
  output << ",\"libraryVersion\":";
  append_string(output, meta.library_version);
  output << "}}";
}

void append_event_payload(std::ostream &output, const log_payload &payload) {
  std::visit(
      [&output](const auto &event) {
        using event_type = std::decay_t<decltype(event)>;
        if constexpr (std::is_same_v<event_type, order_released>) {
          output << ",\"type\":\"order_released\",\"payload\":{\"order\":";
          append_string(output, event.order.str());
          output << ",\"product\":";
          append_string(output, event.product.str());
          output << ",\"quantity\":" << event.quantity << '}';
        } else if constexpr (std::is_same_v<event_type, order_completed>) {
          output << ",\"type\":\"order_completed\",\"payload\":{\"order\":";
          append_string(output, event.order.str());
          output << ",\"quantity\":" << event.quantity
                 << ",\"late\":" << (event.late ? "true" : "false") << '}';
        } else if constexpr (std::is_same_v<event_type, order_cancelled>) {
          output << ",\"type\":\"order_cancelled\",\"payload\":{\"order\":";
          append_string(output, event.order.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, job_created>) {
          output << ",\"type\":\"job_created\",\"payload\":{\"job\":";
          append_string(output, event.job.str());
          output << ",\"order\":";
          append_string(output, event.order.str());
          output << ",\"quantity\":" << event.quantity << '}';
        } else if constexpr (std::is_same_v<event_type, job_moved>) {
          output << ",\"type\":\"job_moved\",\"payload\":{\"job\":";
          append_string(output, event.job.str());
          output << ",\"from\":";
          append_string(output, event.from.str());
          output << ",\"to\":";
          append_string(output, event.to.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, step_started>) {
          output << ",\"type\":\"step_started\",\"payload\":{\"job\":";
          append_string(output, event.job.str());
          output << ",\"step\":";
          append_string(output, event.step.str());
          output << ",\"resource\":";
          append_string(output, event.resource.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, step_finished>) {
          output << ",\"type\":\"step_finished\",\"payload\":{\"job\":";
          append_string(output, event.job.str());
          output << ",\"step\":";
          append_string(output, event.step.str());
          output << ",\"resource\":";
          append_string(output, event.resource.str());
          output << ",\"good\":" << event.good << ",\"scrap\":" << event.scrap
                 << '}';
        } else if constexpr (std::is_same_v<event_type, step_interrupted>) {
          output << ",\"type\":\"step_interrupted\",\"payload\":{\"id\":";
          append_string(output, event.id.str());
          output << ",\"step\":";
          append_string(output, event.step.str());
          output << ",\"resource\":";
          append_string(output, event.resource.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, resource_failed>) {
          output << ",\"type\":\"resource_failed\",\"payload\":{\"resource\":";
          append_string(output, event.resource.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, resource_repaired>) {
          output
              << ",\"type\":\"resource_repaired\",\"payload\":{\"resource\":";
          append_string(output, event.resource.str());
          output << '}';
        } else if constexpr (std::is_same_v<event_type, resource_shift>) {
          output << ",\"type\":\"resource_shift\",\"payload\":{\"resource\":";
          append_string(output, event.resource.str());
          output << ",\"on_shift\":" << (event.on_shift ? "true" : "false")
                 << '}';
        } else if constexpr (std::is_same_v<event_type, stock_changed>) {
          output << ",\"type\":\"stock_changed\",\"payload\":{\"buffer\":";
          append_string(output, event.buffer.str());
          output << ",\"item\":";
          append_string(output, event.item.str());
          output << ",\"delta\":" << event.delta << ",\"level\":" << event.level
                 << '}';
        } else if constexpr (std::is_same_v<event_type, stock_out>) {
          output << ",\"type\":\"stock_out\",\"payload\":{\"buffer\":";
          append_string(output, event.buffer.str());
          output << ",\"item\":";
          append_string(output, event.item.str());
          output << ",\"shortfall\":" << event.shortfall << '}';
        } else if constexpr (std::is_same_v<event_type, day_snapshot>) {
          output << ",\"type\":\"day_snapshot\",\"payload\":";
          append_snapshot_payload(output, event.buffers, event.resources,
                                    event.jobs);
        } else {
          static_assert(unsupported_event<event_type>,
                        "Add NDJSON serialization for this log event.");
        }
      },
      payload);
}

// ---------------------------------------------------------------------------
// Canonical serialization + FNV-1a for hash_of. Every entity becomes one
// line; lines are sorted lexicographically (each line starts with its id,
// so this is sorted-id order with deterministic tie-breaks) and appended
// under a versioned prefix. Doubles enter via their bit patterns so the
// result never depends on text formatting or std::hash.
// ---------------------------------------------------------------------------

[[nodiscard]] std::string hex64(std::uint64_t value) {
  constexpr std::array<char, 16> digits{'0', '1', '2', '3', '4', '5', '6', '7',
                                       '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'};
  std::string result(16, '0');
  for (int i = 15; i >= 0; --i) {
    result[static_cast<std::size_t>(i)] =
        digits[static_cast<std::size_t>(value & 0xfu)];
    value >>= 4;
  }
  return result;
}

[[nodiscard]] std::string double_bits(double value) {
  return hex64(std::bit_cast<std::uint64_t>(value));
}

void append_quoted(std::string &output, std::string_view value) {
  output.push_back('"');
  output += json_escape(value);
  output.push_back('"');
}

void append_sorted_lines(std::string &output, std::vector<std::string> lines) {
  std::sort(lines.begin(), lines.end());
  for (const std::string &line : lines) {
    output += line;
    output.push_back('\n');
  }
}

[[nodiscard]] std::string distribution_canonical(
    const distribution &model) {
  return std::visit(
      [](const auto &value) {
        using value_t = std::decay_t<decltype(value)>;
        std::string result;
        if constexpr (std::is_same_v<value_t, constant>) {
          result = "constant(" + double_bits(value.value) + ")";
        } else if constexpr (std::is_same_v<value_t, uniform>) {
          result = "uniform(" + double_bits(value.lo) + "," +
                   double_bits(value.hi) + ")";
        } else if constexpr (std::is_same_v<value_t, exponential>) {
          result = "exponential(" + double_bits(value.mean) + ")";
        } else if constexpr (std::is_same_v<value_t, normal>) {
          result = "normal(" + double_bits(value.mean) + "," +
                   double_bits(value.stddev) + "," + double_bits(value.min) +
                   ")";
        } else if constexpr (std::is_same_v<value_t, triangular>) {
          result = "triangular(" + double_bits(value.lo) + "," +
                   double_bits(value.hi) + "," + double_bits(value.mode) +
                   ")";
        } else if constexpr (std::is_same_v<value_t, log_normal>) {
          result = "log_normal(" + double_bits(value.mu) + "," +
                   double_bits(value.sigma) + ")";
        } else { // empirical
          result = "empirical(" + std::to_string(value.samples.size());
          for (const double sample : value.samples) {
            result += "," + double_bits(sample);
          }
          result += ")";
        }
        return result;
      },
      model);
}

[[nodiscard]] std::string optional_id_canonical(
    const std::optional<item_id> &value) {
  if (!value.has_value()) {
    return "-";
  }
  std::string result;
  append_quoted(result, value.value().str());
  return result;
}

[[nodiscard]] std::string optional_int64_canonical(
    const std::optional<std::int64_t> &value) {
  return value.has_value() ? std::to_string(value.value()) : std::string{"-"};
}

[[nodiscard]] std::string
calendar_canonical(const factory::calendar &model) {
  std::vector<std::string> windows;
  windows.reserve(model.windows.size());
  for (const shift_window &window : model.windows) {
    windows.push_back(std::to_string(window.start) + ":" +
                       std::to_string(window.end));
  }
  std::sort(windows.begin(), windows.end());
  std::string result = "period=" + std::to_string(model.period) + ";windows=[";
  for (const std::string &window : windows) {
    result += window;
    result.push_back(',');
  }
  result.push_back(']');
  return result;
}

[[nodiscard]] std::string policy_canonical(const policy_config &model) {
  std::vector<std::string> reorders;
  reorders.reserve(model.reorder_points.size());
  for (const reorder_point &point : model.reorder_points) {
    std::string line;
    append_quoted(line, point.buffer.str());
    line.push_back(',');
    append_quoted(line, point.item.str());
    line += "," + std::to_string(point.reorder_at) + "," +
            std::to_string(point.order_up_to);
    reorders.push_back(std::move(line));
  }
  std::sort(reorders.begin(), reorders.end());
  std::string result = "dispatch=";
  append_quoted(result, model.dispatch_rule);
  result += ";lot=";
  append_quoted(result, model.lot_sizing);
  result += ";reorder=[";
  for (const std::string &line : reorders) {
    result += line;
    result.push_back(',');
  }
  result += "];params=[";
  for (const auto &[key, value] : model.params) { // map: already sorted
    append_quoted(result, key);
    result.push_back('=');
    append_quoted(result, value);
    result.push_back(',');
  }
  result.push_back(']');
  return result;
}

[[nodiscard]] std::string order_canonical(const order_release &order) {
  std::string line;
  append_quoted(line, order.id.str());
  line += ";product=";
  append_quoted(line, order.product.str());
  line += ";quantity=" + std::to_string(order.quantity);
  line += ";release=" + std::to_string(order.release_at);
  line += ";due=" + optional_int64_canonical(order.due);
  line += ";priority=" + std::to_string(order.priority);
  return line;
}

[[nodiscard]] std::string command_canonical(const command &model) {
  return std::visit(
      [](const auto &value) {
        using value_t = std::decay_t<decltype(value)>;
        if constexpr (std::is_same_v<value_t, force_breakdown>) {
          std::string result = "force_breakdown:";
          append_quoted(result, value.resource.str());
          result += "," + std::to_string(value.repair_time);
          return result;
        } else if constexpr (std::is_same_v<value_t, set_resource_online>) {
          std::string result = "set_resource_online:";
          append_quoted(result, value.source.str());
          result += value.online ? ",1" : ",0";
          return result;
        } else if constexpr (std::is_same_v<value_t, release_order>) {
          return "release_order:" + order_canonical(value.order);
        } else if constexpr (std::is_same_v<value_t, cancel_order>) {
          std::string result = "cancel_order:";
          append_quoted(result, value.order.str());
          return result;
        } else { // change_policy
          return "change_policy:" + policy_canonical(value.policy);
        }
      },
      model);
}

[[nodiscard]] std::string fnv1a_hex(std::string_view canonical) {
  std::uint64_t hash = 14695981039346656037ULL;
  for (const unsigned char byte :
       std::span<const unsigned char>(
           reinterpret_cast<const unsigned char *>(canonical.data()),
           canonical.size())) {
    hash ^= byte;
    hash *= 1099511628211ULL;
  }
  return hex64(hash);
}

[[nodiscard]] std::string_view
queue_discipline_string(queue_discipline value) noexcept {
  switch (value) {
  case queue_discipline::fifo:
    return "fifo";
  case queue_discipline::lifo:
    return "lifo";
  case queue_discipline::priority:
    return "priority";
  }
  return "fifo";
}

[[nodiscard]] std::string_view
resource_kind_string(resource_kind value) noexcept {
  switch (value) {
  case resource_kind::machine:
    return "machine";
  case resource_kind::worker:
    return "worker";
  case resource_kind::tool:
    return "tool";
  case resource_kind::transporter:
    return "transporter";
  }
  return "machine";
}

[[nodiscard]] std::string_view
time_unit_string(time::time_unit value) noexcept {
  switch (value) {
  case time::time_unit::millisecond:
    return "millisecond";
  case time::time_unit::second:
    return "second";
  case time::time_unit::minute:
    return "minute";
  case time::time_unit::hour:
    return "hour";
  case time::time_unit::day:
    return "day";
  }
  return "minute";
}

} // namespace

parse_result<factory_def> parse_factory(std::string_view) {
  parse_result<factory_def> result;
  result.diagnostics.push_back(diagnostic{
      severity::error, "$", "parse_factory is not implemented"});
  return result;
}

std::string to_json(const snapshot &model) {
  std::ostringstream output;
  append_snapshot_payload(output, model.buffers, model.resources, model.jobs);
  return output.str();
}

std::string to_ndjson(std::span<const log_record> log) {
  std::ostringstream output;
  for (const log_record &record : log) {
    output << "{\"seq\":" << record.seq << ",\"time\":" << record.time;
    append_event_payload(output, record.paylod);
    output << "}\n";
  }
  return output.str();
}

std::string to_run_summary_ndjson(const run_report &report,
                                  std::uint64_t seq) {
  std::ostringstream output;
  output << "{\"seq\":" << seq << ",\"time\":" << report.meta.end_time
         << ",\"type\":\"run_summary\",\"payload\":";
  append_run_summary_payload(output, report.kpis, report.meta);
  output << "}\n";
  return output.str();
}

std::string hash_of(const factory_def &model) {
  std::string canonical = "factory_def:v1\nschema_version=";
  append_quoted(canonical, model.schema_version);
  canonical += "\nname=";
  append_quoted(canonical, model.name);
  canonical.push_back('\n');

  std::vector<std::string> lines;
  lines.reserve(model.items.size());
  for (const item_def &item : model.items) {
    std::string line;
    append_quoted(line, item.id.str());
    line += ";name=";
    append_quoted(line, item.name);
    line += ";unit=";
    append_quoted(line, item.unit);
    line += item.is_raw_material ? ";raw=1" : ";raw=0";
    line += item.is_finished_good ? ";finished=1" : ";finished=0";
    lines.push_back(std::move(line));
  }
  canonical += "items:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.buffers.size());
  for (const buffer_def &buffer : model.buffers) {
    std::string line;
    append_quoted(line, buffer.id.str());
    line += ";name=";
    append_quoted(line, buffer.name);
    line += ";restricted=" + optional_id_canonical(buffer.restricted_to);
    line += ";capacity=" + optional_int64_canonical(buffer.capacity);
    line += ";discipline=";
    line += queue_discipline_string(buffer.discipline);
    lines.push_back(std::move(line));
  }
  canonical += "buffers:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.resources.size());
  for (const resource_def &resource : model.resources) {
    std::string line;
    append_quoted(line, resource.id.str());
    line += ";name=";
    append_quoted(line, resource.name);
    line += ";kind=";
    line += resource_kind_string(resource.kind);
    line += ";units=" + std::to_string(resource.units);
    line += ";calendar=";
    line += resource.calendar.has_value()
                ? calendar_canonical(resource.calendar.value())
                : "-";
    line += ";failure=";
    if (resource.failure.has_value()) {
      const failure_model &failure = resource.failure.value();
      line += "ttf=(" + distribution_canonical(failure.time_to_failure) +
              ");ttr=(" + distribution_canonical(failure.time_to_repair) +
              ");preemptive=";
      line += failure.preemptive ? "1" : "0";
    } else {
      line += "-";
    }
    lines.push_back(std::move(line));
  }
  canonical += "resources:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.routings.size());
  for (const routing_def &routing : model.routings) {
    std::string line;
    append_quoted(line, routing.id.str());
    line += ";product=";
    append_quoted(line, routing.product.str());
    line += ";steps=[";
    std::size_t step_index = 0;
    for (const step_def &step : routing.steps) {
      // Step order is routing semantics, so it stays indexed (not sorted);
      // id-keyed collections inside a step are sorted.
      line += "(" + std::to_string(step_index++) + ":";
      append_quoted(line, step.id.str());
      line += ";name=";
      append_quoted(line, step.name);
      line += ";eligible=[";
      std::vector<std::string> eligible;
      eligible.reserve(step.eligible_resources.size());
      for (const resource_id &resource : step.eligible_resources) {
        std::string entry;
        append_quoted(entry, resource.str());
        eligible.push_back(std::move(entry));
      }
      std::sort(eligible.begin(), eligible.end());
      for (const std::string &entry : eligible) {
        line += entry;
        line.push_back(',');
      }
      line += "];process=(" + distribution_canonical(step.process_time) + ")";
      line += ";setup=";
      line += step.setup_time.has_value()
                  ? distribution_canonical(step.setup_time.value())
                  : "-";
      line += ";in=";
      append_quoted(line, step.input_buffer.str());
      line += ";out=";
      append_quoted(line, step.output_buffer.str());
      const auto append_bom = [&line](const char *label,
                                      const std::vector<bom_line> &bom) {
        std::vector<std::string> parts;
        parts.reserve(bom.size());
        for (const bom_line &part : bom) {
          std::string entry;
          append_quoted(entry, part.item.str());
          entry += ":" + std::to_string(part.quantity);
          parts.push_back(std::move(entry));
        }
        std::sort(parts.begin(), parts.end());
        line += label;
        line.push_back('[');
        for (const std::string &part : parts) {
          line += part;
          line.push_back(',');
        }
        line.push_back(']');
      };
      append_bom(";consumes=", step.consumes);
      append_bom(";produces=", step.produces);
      line += ";yield=" + double_bits(step.yield);
      line += "),";
    }
    line.push_back(']');
    lines.push_back(std::move(line));
  }
  canonical += "routings:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.transports.size());
  for (const transport_def &transport : model.transports) {
    std::string line;
    append_quoted(line, transport.from.str());
    line.push_back(',');
    append_quoted(line, transport.to.str());
    line += ";travel=(" + distribution_canonical(transport.travel_time) + ")";
    line += ";transporter=";
    if (transport.transporter.has_value()) {
      append_quoted(line, transport.transporter.value().str());
    } else {
      line.push_back('-');
    }
    lines.push_back(std::move(line));
  }
  canonical += "transports:\n";
  append_sorted_lines(canonical, std::move(lines));

  return fnv1a_hex(canonical);
}

std::string hash_of(const scenario &model) {
  std::string canonical = "scenario:v1\nid=";
  append_quoted(canonical, model.id);
  canonical += "\nname=";
  append_quoted(canonical, model.name);
  canonical += "\nseed=" + std::to_string(model.seed);
  canonical += "\nhorizon=" + std::to_string(model.horizon);
  canonical += "\nwarmup=" + std::to_string(model.warmup);
  canonical += "\ntime_unit=";
  canonical += time_unit_string(model.time_unit);
  canonical.push_back('\n');

  std::vector<std::string> lines;
  lines.reserve(model.orders.size());
  for (const order_release &order : model.orders) {
    lines.push_back(order_canonical(order));
  }
  canonical += "orders:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.demand.size());
  for (const stochastic_demand &demand : model.demand) {
    std::string line;
    append_quoted(line, demand.product.str());
    line += ";interarrival=(" + distribution_canonical(demand.interarrival) +
            ")";
    line += ";batch=(" + distribution_canonical(demand.batch_size) + ")";
    line += ";lead=";
    line += demand.lead_time.has_value()
                ? std::to_string(demand.lead_time.value())
                : "-";
    lines.push_back(std::move(line));
  }
  canonical += "demand:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.init_state.buffers.size());
  for (const buffer_level &level : model.init_state.buffers) {
    std::string line;
    append_quoted(line, level.buffer.str());
    line.push_back(',');
    append_quoted(line, level.item.str());
    line += "=" + std::to_string(level.quantity);
    lines.push_back(std::move(line));
  }
  canonical += "init_buffers:\n";
  append_sorted_lines(canonical, std::move(lines));

  lines.clear();
  lines.reserve(model.init_state.wip.size());
  for (const wip_job &job : model.init_state.wip) {
    std::string line;
    append_quoted(line, job.job.str());
    line += ";order=";
    append_quoted(line, job.order.str());
    line += ";routing=";
    append_quoted(line, job.routing.str());
    line += ";next_step=";
    append_quoted(line, job.next_step.str());
    line += ";location=";
    append_quoted(line, job.location.str());
    line += ";quantity=" + std::to_string(job.quantity);
    lines.push_back(std::move(line));
  }
  canonical += "init_wip:\n";
  append_sorted_lines(canonical, std::move(lines));

  canonical += "policy=" + policy_canonical(model.policy) + "\n";

  lines.clear();
  lines.reserve(model.scheduled_commands.size());
  for (const scheduled_command &scheduled : model.scheduled_commands) {
    lines.push_back(std::to_string(scheduled.at) + ":" +
                    command_canonical(scheduled.cmd));
  }
  canonical += "scheduled:\n";
  append_sorted_lines(canonical, std::move(lines));

  return fnv1a_hex(canonical);
}

} // namespace factory
