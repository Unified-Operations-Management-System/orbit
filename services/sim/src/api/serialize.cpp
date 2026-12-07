#include <api/serialize.hpp>

#include <iomanip>
#include <sstream>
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
        } else {
          static_assert(unsupported_event<event_type>,
                        "Add NDJSON serialization for this log event.");
        }
      },
      payload);
}

} // namespace

parse_result<factory_def> parse_factory(std::string_view) { return {}; }

parse_result<scenario> parse_scenario(std::string_view) { return {}; }

parse_result<command> parse_command(std::string_view) { return {}; }

std::string to_json(const factory_def &) { return {}; }

std::string to_json(const scenario &) { return {}; }

std::string to_json(const snapshot &) { return {}; }

std::string to_json(const kpi_report &) { return {}; }

std::string to_json(const run_report &) { return {}; }

std::string to_ndjson(std::span<const log_record> log) {
  std::ostringstream output;
  for (const log_record &record : log) {
    output << "{\"seq\":" << record.seq << ",\"time\":" << record.time;
    append_event_payload(output, record.paylod);
    output << "}\n";
  }
  return output.str();
}

parse_result<std::vector<log_record>> parse_ndjson(std::string_view) {
  return {};
}

std::string hash_of(const factory_def &) { return {}; }

std::string hash_of(const scenario &) { return {}; }

} // namespace factory
