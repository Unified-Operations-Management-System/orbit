#include <api/serialize.hpp>
#include <api/simulator.hpp>
#include <api/verify.hpp>

#include <arguments.hpp>

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <system_error>
#include <vector>

namespace {

void require(bool condition, std::string_view message) {
  if (!condition) {
    std::cerr << "test failed: " << message << '\n';
    std::exit(EXIT_FAILURE);
  }
}

constexpr std::string_view valid_schematic = R"json({
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {
      "id": "source",
      "name": "Source",
      "position": {"column": 0, "row": 1},
      "config": {
        "capacityPerMinute": 42.5,
        "enabled": true,
        "parts": [
          {"type": "source", "item": "metal-blank", "quantityPerCycle": 3, "intervalTicks": 8},
          {"type": "processor", "inputItem": "metal-blank", "outputItem": "cut-component", "processingTicks": 5, "scrapPercent": 0}
        ]
      }
    },
    {
      "id": "sink",
      "name": "Sink",
      "position": {"column": 127, "row": 126},
      "config": {"capacityPerMinute": 0, "enabled": false, "parts": []}
    }
  ],
  "connections": [{"id": "wire-1", "from": "source", "to": "sink"}]
})json";

constexpr std::string_view valid_flow_schematic = R"json({
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {"id":"source","name":"Source","position":{"column":1,"row":1},
      "config":{"capacityPerMinute":60,"enabled":true,
        "parts":[{"type":"source","item":"ore","quantityPerCycle":2,"intervalTicks":4}]}},
    {"id":"assembler","name":"Assembler","position":{"column":2,"row":1},
      "config":{"capacityPerMinute":60,"enabled":true,
        "parts":[{"type":"processor","inputItem":"ore","outputItem":"plate","processingTicks":3,"scrapPercent":1}]}},
    {"id":"destination","name":"Destination","position":{"column":3,"row":1},
      "config":{"capacityPerMinute":60,"enabled":true,
        "parts":[{"type":"sink","item":"plate","quantityPerCycle":1}]}}
  ],
  "connections":[
    {"id":"ore-line","from":"source","to":"assembler","delayTicks":2},
    {"id":"plate-line","from":"assembler","to":"destination","delayTicks":3}
  ]
})json";

constexpr std::string_view blocked_flow_schematic = R"json({
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {"id":"source","name":"Source","position":{"column":1,"row":1},
      "config":{"capacityPerMinute":60,"enabled":true,
        "parts":[{"type":"source","item":"ore","quantityPerCycle":2,"intervalTicks":4}]}},
    {"id":"destination","name":"Destination","position":{"column":3,"row":1},
      "config":{"capacityPerMinute":60,"enabled":true,
        "parts":[{"type":"sink","item":"plate","quantityPerCycle":1}]}}
  ],
  "connections":[]
})json";

std::string nested_arrays(std::size_t depth) {
  return std::string(depth, '[') + std::string(depth, ']');
}

std::string read_file_text(const std::filesystem::path &path) {
  std::ifstream input(path, std::ios::binary);
  require(static_cast<bool>(input), "test output file is readable");
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

std::string shell_quote(const std::filesystem::path &path) {
  std::string quoted = "'";
  for (const char character : path.string()) {
    if (character == '\'')
      quoted += "'\\''";
    else
      quoted.push_back(character);
  }
  quoted.push_back('\'');
  return quoted;
}

struct cli_run_result {
  int exit_code{-1};
  std::string stdout_text;
  std::string stderr_text;
};

std::filesystem::path find_factory_cli() {
  const char *from_env = std::getenv("FACTORY_CLI_PATH");
  std::vector<std::filesystem::path> candidates;
  if (from_env != nullptr)
    candidates.emplace_back(from_env);
  candidates.emplace_back("cli/factory_cli");
  candidates.emplace_back("../cli/factory_cli");
  candidates.emplace_back("core/build/cli/factory_cli");
  candidates.emplace_back("../../core/build/cli/factory_cli");
  for (const std::filesystem::path &candidate : candidates) {
    std::error_code error;
    if (std::filesystem::is_regular_file(candidate, error))
      return candidate;
  }
  require(false, "factory_cli binary not found (set FACTORY_CLI_PATH)");
  return {};
}

cli_run_result run_factory_cli(const std::filesystem::path &cli,
                               const std::string &arguments,
                               const std::string *stdin_data) {
  static int invocation{0};
  const std::filesystem::path workdir =
      std::filesystem::temp_directory_path() /
      ("factory_u2_cli_test_" + std::to_string(++invocation));
  std::error_code ignored;
  std::filesystem::remove_all(workdir, ignored);
  std::filesystem::create_directories(workdir);
  const std::filesystem::path stdin_path = workdir / "input.json";
  const std::filesystem::path stdout_path = workdir / "stdout.txt";
  const std::filesystem::path stderr_path = workdir / "stderr.txt";
  const std::filesystem::path code_path = workdir / "exit-code.txt";

  if (stdin_data != nullptr) {
    std::ofstream input(stdin_path, std::ios::binary);
    require(static_cast<bool>(input), "CLI stdin fixture is writable");
    input << *stdin_data;
    require(static_cast<bool>(input), "CLI stdin fixture is written");
  }

  std::string command = shell_quote(cli) + " " + arguments;
  if (stdin_data != nullptr)
    command += " < " + shell_quote(stdin_path);
  command += " > " + shell_quote(stdout_path) + " 2> " +
             shell_quote(stderr_path) + "; printf '%s' \"$?\" > " +
             shell_quote(code_path);
  (void)std::system(command.c_str());

  cli_run_result result;
  result.exit_code = std::stoi(read_file_text(code_path));
  result.stdout_text = read_file_text(stdout_path);
  result.stderr_text = read_file_text(stderr_path);
  std::filesystem::remove_all(workdir, ignored);
  return result;
}

std::vector<std::string> split_lines(const std::string &text) {
  std::vector<std::string> lines;
  std::size_t start = 0;
  while (start < text.size()) {
    const std::size_t newline = text.find('\n', start);
    if (newline == std::string::npos) {
      lines.push_back(text.substr(start));
      break;
    }
    lines.push_back(text.substr(start, newline - start));
    start = newline + 1;
  }
  return lines;
}

std::size_t count_occurrences(const std::string &text,
                              std::string_view needle) {
  std::size_t count = 0;
  std::size_t pos = 0;
  while ((pos = text.find(needle, pos)) != std::string::npos) {
    ++count;
    pos += needle.size();
  }
  return count;
}

std::string fnv1a64_hex(const std::string &data) {
  std::uint64_t hash = 14695981039346656037ULL;
  for (const unsigned char byte : data) {
    hash ^= byte;
    hash *= 1099511628211ULL;
  }
  static constexpr char digits[] = "0123456789abcdef";
  std::string out(16, '0');
  for (int i = 15; i >= 0; --i) {
    out[static_cast<std::size_t>(i)] = digits[hash & 0xfU];
    hash >>= 4;
  }
  return out;
}

bool parse_envelope_numbers(const std::string &line, std::uint64_t &seq,
                            std::int64_t &time) {
  const auto read_field = [&](std::string_view key, std::int64_t &value) {
    const std::string marker = "\"" + std::string(key) + "\":";
    const std::size_t pos = line.find(marker);
    if (pos == std::string::npos)
      return false;
    const std::size_t begin = pos + marker.size();
    const std::size_t end = line.find_first_of(",}", begin);
    if (end == std::string::npos)
      return false;
    try {
      value = std::stoll(line.substr(begin, end - begin));
    } catch (...) {
      return false;
    }
    return true;
  };
  std::int64_t seq_value = 0;
  return read_field("seq", seq_value) && read_field("time", time) &&
         (seq = static_cast<std::uint64_t>(seq_value), true);
}

std::string prefix_through_snapshots(const std::string &text,
                                     std::size_t snapshot_count) {
  std::string prefix;
  std::size_t seen = 0;
  for (const std::string &line : split_lines(text)) {
    prefix += line;
    prefix.push_back('\n');
    if (line.find("\"type\":\"day_snapshot\"") != std::string::npos &&
        ++seen == snapshot_count) {
      break;
    }
  }
  return prefix;
}

std::string make_envelope(std::string_view schematic_json,
                          std::string_view scenario_json) {
  return "{\"schematic\":" + std::string(schematic_json) +
         ",\"scenario\":" + std::string(scenario_json) + "}";
}

} // namespace

int main() {
  const factory::parse_result<factory::schematic> parsed =
      factory::parse_schematic(valid_schematic);
  require(parsed.value.has_value(), "valid schematic parses");
  require(parsed.diagnostics.empty(), "valid schematic has no diagnostics");
  require(parsed.value->blocks.size() == 2, "blocks are parsed");
  require(parsed.value->blocks[0].position.column == 0,
          "zero-based block columns are preserved");
  require(parsed.value->blocks[0].config.capacity_per_minute == 42.5,
          "block configuration is parsed");
  require(parsed.value->blocks[0].config.parts.size() == 2,
          "multiple functional parts are parsed");
  require(std::holds_alternative<
              factory::schematic_block_config::source_part>(
              parsed.value->blocks[0].config.parts[0]),
          "source part type is preserved");
  require(std::holds_alternative<
              factory::schematic_block_config::processor_part>(
              parsed.value->blocks[0].config.parts[1]),
          "processor part type is preserved");
  const auto invalid_part = factory::parse_schematic(
      R"json({"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},"blocks":[{"id":"a","name":"A","position":{"column":0,"row":0},"config":{"capacityPerMinute":1,"enabled":true,"parts":[{"type":"buffer","item":"widget","capacity":2,"initialStock":3}]}}],"connections":[]})json");
  require(!invalid_part.value.has_value(),
          "buffer stock above capacity is rejected");
  require(!parsed.value->blocks[1].config.enabled,
          "false block configuration is preserved");
  require(parsed.value->connections.size() == 1, "connections are parsed");
  require(parsed.value->connections[0].from == "source" &&
              parsed.value->connections[0].to == "sink",
          "connection direction is preserved");
  require(parsed.value->connections[0].delay_ticks == 1,
          "legacy connection delay defaults to one tick");

  const auto invalid = factory::parse_schematic(
      R"json({"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},"blocks":[{"id":"a","name":"A","position":{"column":128,"row":0},"config":{"capacityPerMinute":1,"enabled":true}}],"connections":[]})json");
  require(!invalid.value.has_value(), "out-of-range position is rejected");
  require(!invalid.diagnostics.empty(), "invalid input has a diagnostic");
  require(invalid.diagnostics.front().path == "$.blocks[0].position.column",
          "validation diagnostic identifies the invalid field");

  const auto duplicate_id = factory::parse_schematic(
      R"json({"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},"blocks":[{"id":"a","name":"A","position":{"column":0,"row":0},"config":{"capacityPerMinute":1,"enabled":true}},{"id":"a","name":"B","position":{"column":1,"row":0},"config":{"capacityPerMinute":1,"enabled":true}}],"connections":[]})json");
  require(!duplicate_id.value.has_value(), "duplicate block IDs are rejected");

  const auto missing_endpoint = factory::parse_schematic(
      R"json({"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},"blocks":[],"connections":[{"id":"wire","from":"missing","to":"other"}]})json");
  require(!missing_endpoint.value.has_value(),
          "connections to unknown blocks are rejected");

  const auto valid_flow = factory::parse_schematic(valid_flow_schematic);
  require(valid_flow.value.has_value(), "valid material flow parses");
  require(valid_flow.value->connections[0].delay_ticks == 2,
          "transport delay is parsed");
  require(factory::verify_schematic(*valid_flow.value).empty(),
          "connected source, assembler, and destination verify");
  require(factory::verify_schematic_structured(*valid_flow.value).empty(),
          "structured verify agrees on a valid flow");

  // U8: structured diagnostics carry block attribution; the legacy
  // string API returns exactly their messages in order.
  {
    const auto blocked =
        factory::parse_schematic(std::string(blocked_flow_schematic));
    require(blocked.value.has_value(), "blocked-flow schematic parses");
    const std::vector<factory::verify_diagnostic> structured =
        factory::verify_schematic_structured(*blocked.value);
    const std::vector<std::string> legacy =
        factory::verify_schematic(*blocked.value);
    require(!structured.empty() && structured.size() == legacy.size(),
            "structured and legacy verify report the same diagnostics");
    bool saw_destination = false;
    for (std::size_t i = 0; i < structured.size(); ++i) {
      require(structured[i].message == legacy[i],
              "legacy verify_schematic returns structured messages");
      require(structured[i].severity == "error",
              "verify diagnostics are errors");
      if (structured[i].block_id.has_value() &&
          structured[i].block_id.value() == "destination") {
        saw_destination = true;
        require(structured[i].path == "$.blocks[1]",
                "unreachable destination path names its block index");
        require(structured[i].message.find("Destination") !=
                    std::string::npos,
                "unreachable destination diagnostic names the destination");
      }
    }
    require(saw_destination,
            "structured verify attributes the unreachable-sink block");
  }

  const auto incompatible_flow = factory::parse_schematic(
      std::string(valid_flow_schematic).replace(
          std::string(valid_flow_schematic).find("\"inputItem\":\"ore\""),
          std::string("\"inputItem\":\"ore\"").size(),
          "\"inputItem\":\"water\""));
  require(incompatible_flow.value.has_value(),
          "material mismatch remains a structurally valid schematic");
  require(!factory::verify_schematic(*incompatible_flow.value).empty(),
          "material-incompatible assembly flow fails verification");

  const auto invalid_delay = factory::parse_schematic(
      std::string(valid_flow_schematic).replace(
          std::string(valid_flow_schematic).find("\"delayTicks\":2"),
          std::string("\"delayTicks\":2").size(), "\"delayTicks\":0"));
  require(!invalid_delay.value.has_value(),
          "zero transport delay is rejected");

  const auto bad_json = factory::parse_schematic("{");
  require(!bad_json.value.has_value(), "malformed JSON is rejected");

  const auto cli_arguments =
      factory::cli::parse_arguments({"--layout-json", valid_schematic});
  require(cli_arguments.value.has_value(), "CLI accepts layout JSON");
  require(cli_arguments.value->layout_json == valid_schematic,
          "CLI preserves the full JSON argument");

  const auto stdin_cli_arguments =
      factory::cli::parse_arguments({"--layout-stdin"});
  require(stdin_cli_arguments.value.has_value(),
          "CLI accepts schematic input from stdin");
  require(stdin_cli_arguments.value->layout_stdin,
          "CLI records stdin layout mode");
  const auto verify_cli_arguments =
      factory::cli::parse_arguments({"--verify", "--layout-stdin"});
  require(verify_cli_arguments.value.has_value() &&
              verify_cli_arguments.value->verify,
          "CLI accepts verifier mode");
  const auto diagnostics_cli_arguments = factory::cli::parse_arguments(
      {"--diagnostics-json", "--layout-stdin"});
  require(diagnostics_cli_arguments.value.has_value() &&
              diagnostics_cli_arguments.value->diagnostics_json,
          "CLI accepts --diagnostics-json mode");
  require(!factory::cli::parse_arguments(
               {"--diagnostics-json", "--diagnostics-json", "--layout-stdin"})
               .value.has_value(),
          "CLI rejects duplicate --diagnostics-json");
  require(!factory::cli::parse_arguments({"--help", "--diagnostics-json"})
               .value.has_value(),
          "CLI rejects --help combined with --diagnostics-json");

  const auto conflicting_cli_arguments =
      factory::cli::parse_arguments(
          {"--layout-stdin", "--layout-json", valid_schematic});
  require(!conflicting_cli_arguments.value.has_value(),
          "CLI rejects conflicting layout input modes");

  const auto missing_cli_value =
      factory::cli::parse_arguments({"--layout-json"});
  require(!missing_cli_value.value.has_value(),
          "CLI rejects a missing layout value");

  const auto unknown_cli_argument =
      factory::cli::parse_arguments({"--unknown"});
  require(!unknown_cli_argument.value.has_value(),
          "CLI rejects unknown arguments");

  require(factory::cli::parse_arguments({"--help"}).value.has_value(),
          "CLI accepts --help alone");
  require(!factory::cli::parse_arguments({"--help", "--verify"})
               .value.has_value(),
          "CLI rejects --help combined with --verify");
  require(!factory::cli::parse_arguments({"--verify", "--help"})
               .value.has_value(),
          "CLI rejects --verify combined with --help");

  const auto depth_at_cap = factory::parse_schematic(nested_arrays(256));
  require(!depth_at_cap.value.has_value(),
          "256-deep arrays are not a schematic");
  require(!depth_at_cap.diagnostics.empty() &&
              depth_at_cap.diagnostics.front().message.find(
                  "must be an object") != std::string::npos,
          "256-deep nesting is within the cap (structural failure, not depth)");
  const auto depth_over_cap = factory::parse_schematic(nested_arrays(257));
  require(!depth_over_cap.value.has_value(),
          "257-deep arrays are rejected");
  require(!depth_over_cap.diagnostics.empty() &&
              depth_over_cap.diagnostics.front().message.find(
                  "nesting depth") != std::string::npos,
          "257-deep nesting exceeds the depth cap");
  const auto depth_extreme =
      factory::parse_schematic(nested_arrays(30000));
  require(!depth_extreme.value.has_value() &&
              !depth_extreme.diagnostics.empty() &&
              depth_extreme.diagnostics.front().message.find(
                  "nesting depth") != std::string::npos,
          "extremely deep nesting is a clean parse failure, not a crash");

  const std::string oversized_json(std::size_t{16} * 1024 * 1024 + 1, ' ');
  const auto oversized_parse = factory::parse_schematic(oversized_json);
  require(!oversized_parse.value.has_value(),
          "oversized schematic JSON is rejected by the parser");
  require(!oversized_parse.diagnostics.empty() &&
              oversized_parse.diagnostics.front().message.find("16 MiB") !=
                  std::string::npos,
          "oversized schematic diagnostic names the size limit");

  const auto factory_result = factory::parse_factory("{}");
  require(!factory_result.value.has_value(),
          "parse_factory returns no value while unimplemented");
  require(factory::has_errors(factory_result.diagnostics),
          "parse_factory returns an error diagnostic");

  const std::vector<factory::diagnostic> no_diagnostics;
  require(!factory::has_errors(no_diagnostics),
          "has_errors is false for no diagnostics");
  const std::vector<factory::diagnostic> warning_diagnostics{
      {factory::severity::warning, "$", "warning"},
      {factory::severity::info, "$", "info"}};
  require(!factory::has_errors(warning_diagnostics),
          "has_errors is false for warning/info only");
  const std::vector<factory::diagnostic> error_diagnostics{
      {factory::severity::warning, "$", "warning"},
      {factory::severity::error, "$", "error"}};
  require(factory::has_errors(error_diagnostics),
          "has_errors is true when any diagnostic is an error");

  const std::filesystem::path cli_path = find_factory_cli();

  const std::string deep_input = nested_arrays(30000);
  const cli_run_result deep_cli =
      run_factory_cli(cli_path, "--layout-stdin", &deep_input);
  require(deep_cli.exit_code == 2,
          "30000-deep JSON via --layout-stdin exits 2, not a signal");
  require(deep_cli.stdout_text.empty(),
          "30000-deep JSON produces no stdout");
  require(deep_cli.stderr_text.find("nesting depth") != std::string::npos,
          "30000-deep JSON diagnostic mentions the depth cap");

  const cli_run_result oversized_cli =
      run_factory_cli(cli_path, "--layout-stdin", &oversized_json);
  require(oversized_cli.exit_code == 2,
          "oversized stdin exits 2");
  require(oversized_cli.stdout_text.empty(),
          "oversized stdin produces no stdout");
  require(oversized_cli.stderr_text.find("16 MiB") != std::string::npos,
          "oversized stdin diagnostic names the size limit");

  const std::string blocked_flow(blocked_flow_schematic);
  const cli_run_result blocked_cli =
      run_factory_cli(cli_path, "--layout-stdin", &blocked_flow);
  require(blocked_cli.exit_code == 1,
          "blocked-flow schematic in run mode exits 1");
  require(blocked_cli.stdout_text.empty(),
          "blocked-flow run mode leaves stdout empty");
  require(blocked_cli.stderr_text.find("error: ") != std::string::npos,
          "blocked-flow run mode prints diagnostics to stderr");

  const std::string valid_flow_json(valid_flow_schematic);
  const cli_run_result valid_run_cli =
      run_factory_cli(cli_path, "--layout-stdin", &valid_flow_json);
  require(valid_run_cli.exit_code == 0,
          "valid schematic in run mode still exits 0");
  require(valid_run_cli.stderr_text.find("Schematic parsed:") !=
              std::string::npos,
          "valid run mode keeps the parsed summary on stderr");

  const cli_run_result valid_verify_cli =
      run_factory_cli(cli_path, "--verify --layout-stdin", &valid_flow_json);
  require(valid_verify_cli.exit_code == 0,
          "valid schematic in verify mode exits 0");
  require(valid_verify_cli.stdout_text.find("Schematic verified:") !=
              std::string::npos,
          "verify success sentence stays on stdout");

  const cli_run_result help_verify_cli =
      run_factory_cli(cli_path, "--help --verify", nullptr);
  require(help_verify_cli.exit_code == 2,
          "--help --verify exits 2");
  require(help_verify_cli.stdout_text.empty(),
          "--help --verify produces no stdout");
  require(help_verify_cli.stderr_text.find("--help") != std::string::npos,
          "--help --verify diagnostic mentions --help");

  const std::vector<factory::log_record> log{
      {0, 0,
       factory::order_released{factory::order_id{"order\"\n1"},
                               factory::item_id{"item-1"}, 5}},
      {1, 1, factory::order_completed{factory::order_id{"order-1"}, 5, true}},
      {2, 2, factory::order_cancelled{factory::order_id{"order-2"}}},
      {3, 3,
       factory::job_created{factory::job_id{"job-1"},
                            factory::order_id{"order-1"}, 2}},
      {4, 4,
       factory::job_moved{factory::job_id{"job-1"},
                          factory::buffer_id{"buffer-1"},
                          factory::buffer_id{"buffer-2"}}},
      {5, 5,
       factory::step_started{factory::job_id{"job-1"},
                             factory::step_id{"step-1"},
                             factory::resource_id{"resource-1"}}},
      {6, 6,
       factory::step_finished{factory::job_id{"job-1"},
                              factory::step_id{"step-1"},
                              factory::resource_id{"resource-1"}, 4, 1}},
      {7, 7,
       factory::step_interrupted{factory::job_id{"job-1"},
                                 factory::step_id{"step-1"},
                                 factory::resource_id{"resource-1"}}},
      {8, 8, factory::resource_failed{factory::resource_id{"resource-1"}}},
      {9, 9, factory::resource_repaired{factory::resource_id{"resource-1"}}},
      {10, 10,
       factory::resource_shift{factory::resource_id{"resource-1"}, false}},
      {11, 11,
       factory::stock_changed{factory::buffer_id{"buffer-1"},
                              factory::item_id{"item-1"}, -2, 3}},
      {12, 12,
       factory::stock_out{factory::buffer_id{"buffer-1"},
                          factory::item_id{"item-1"}, 2}}};
  const std::string event_stream = factory::to_ndjson(log);
  require(
      event_stream.find(
          R"json({"seq":0,"time":0,"type":"order_released","payload":{"order":"order\"\n1","product":"item-1","quantity":5}})json") !=
          std::string::npos,
      "NDJSON serialization escapes strings and includes event envelopes");
  require(event_stream.find("\"type\":\"stock_out\"") != std::string::npos,
          "NDJSON serialization includes each event variant");
  for (const std::string_view event_type :
       {"order_released", "order_completed", "order_cancelled", "job_created",
        "job_moved", "step_started", "step_finished", "step_interrupted",
        "resource_failed", "resource_repaired", "resource_shift",
        "stock_changed", "stock_out"}) {
    require(event_stream.find("\"type\":\"" + std::string(event_type) + '"') !=
                std::string::npos,
            "NDJSON serialization supports every domain event type");
  }
  require(
      std::count(event_stream.begin(), event_stream.end(), '\n') ==
          static_cast<std::ptrdiff_t>(log.size()),
      "NDJSON serialization writes one newline-terminated event per record");

  // ---- U7: day_snapshot rendering + to_json(snapshot) --------------------
  {
    factory::snapshot snap;
    snap.time = 4;
    snap.last_seq = 9;
    snap.buffers.push_back(factory::buffer_state{
        factory::buffer_id{"b1"}, factory::item_id{"i1"}, 3});
    snap.resources.push_back(factory::resource_state{
        factory::resource_id{"r0"}, factory::resource_status::idle,
        std::nullopt});
    snap.resources.push_back(factory::resource_state{
        factory::resource_id{"r1"}, factory::resource_status::busy,
        factory::job_id{"job-1"}});
    snap.resources.push_back(factory::resource_state{
        factory::resource_id{"r2"}, factory::resource_status::down,
        std::nullopt});
    snap.resources.push_back(factory::resource_state{
        factory::resource_id{"r3"}, factory::resource_status::off_shift,
        std::nullopt});
    snap.jobs.push_back(factory::job_state{factory::job_id{"job-1"},
                                           factory::order_id{"o1"},
                                           factory::step_id{"s1"},
                                           factory::buffer_id{"b1"}, 1});
    const std::string payload = factory::to_json(snap);
    require(payload ==
                R"json({"buffers":[{"buffer":"b1","item":"i1","quantity":3}],"resources":[{"resource":"r0","status":"idle","current_job":null},{"resource":"r1","status":"busy","current_job":"job-1"},{"resource":"r2","status":"down","current_job":null},{"resource":"r3","status":"off_shift","current_job":null}],"jobs":[{"job":"job-1","order":"o1","next_step":"s1","location":"b1","quantity":1}]})json",
            "to_json(snapshot) renders the day_snapshot payload object "
            "(current_job always present, null when idle)");
    const std::vector<factory::log_record> snapshot_log{
        {42, 4, factory::day_snapshot{snap.buffers, snap.resources,
                                      snap.jobs}}};
    require(factory::to_ndjson(snapshot_log) ==
                "{\"seq\":42,\"time\":4,\"type\":\"day_snapshot\","
                "\"payload\":" +
                    payload + "}\n",
            "day_snapshot NDJSON carries the same payload object");
  }

  // ---- U8: run_summary serialization (exact pinned payload) -------------
  {
    factory::run_report summary_report;
    summary_report.meta.schema_version = "1.0";
    summary_report.meta.library_version =
        std::string{factory::k_library_version};
    summary_report.meta.model_hash = "0123456789abcdef";
    summary_report.meta.scenario_hash = "fedcba9876543210";
    summary_report.meta.seed = 7;
    summary_report.meta.end_time = 10;
    summary_report.meta.events_processed = 42;
    summary_report.kpis.window_start = 2;
    summary_report.kpis.window_end = 10;
    summary_report.kpis.products.push_back(factory::product_kpi{
        factory::item_id{"plate"}, 5, 0.5, 3.0, 4.0});
    summary_report.kpis.resources.push_back(factory::resource_kpi{
        factory::resource_id{"proc/resource"}, 0.25, 0.125, 5});
    summary_report.kpis.buffers.push_back(factory::buffer_kpi{
        factory::buffer_id{"proc/buffer"}, 1.5, 3, 0.0});
    summary_report.kpis.mean_wip = 0.75;
    summary_report.kpis.orders_completed = 5;
    summary_report.kpis.orders_late = 1;
    summary_report.kpis.stockout_events = 2;
    require(factory::to_run_summary_ndjson(summary_report, 3) ==
                R"json({"seq":3,"time":10,"type":"run_summary","payload":{"kpis":{"windowStart":2,"windowEnd":10,"products":[{"product":"plate","completed":5,"throughputPerTick":0.5,"meanCycleTime":3,"p95CycleTime":4}],"resources":[{"resource":"proc/resource","utilization":0.25,"downtimeFraction":0.125,"jobsProcessed":5}],"buffers":[{"buffer":"proc/buffer","meanLevel":1.5,"maxLevel":3,"meanWait":0}],"meanWip":0.75,"ordersCompleted":5,"ordersLate":1,"stockoutEvents":2},"meta":{"seed":7,"horizonDays":10,"warmupDays":2,"eventsProcessed":42,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}})json" "\n",
            "run_summary NDJSON pins exact kpis/meta keys and values");
    require(factory::k_library_version == "1.0.0",
            "library version constant is pinned");
  }

  // ---- U7: hash_of ---------------------------------------------------------
  {
    factory::factory_def def;
    def.schema_version = "1.0";
    def.items.push_back(factory::item_def{
        .id = factory::item_id{"widget"}, .name = "widget"});
    def.buffers.push_back(factory::buffer_def{
        .id = factory::buffer_id{"b1"},
        .name = "b1",
        .restricted_to = factory::item_id{"widget"},
        .capacity = 10});
    def.buffers.push_back(factory::buffer_def{
        .id = factory::buffer_id{"b2"}, .name = "b2", .capacity = 5});
    def.resources.push_back(factory::resource_def{
        .id = factory::resource_id{"r1"}, .name = "r1"});

    const std::string model_hash = factory::hash_of(def);
    require(!model_hash.empty() &&
                model_hash == factory::hash_of(def),
            "hash_of(factory_def) is non-empty and stable");
    factory::factory_def changed = def;
    changed.buffers[0].capacity = 11;
    require(factory::hash_of(changed) != model_hash,
            "hash_of(factory_def) changes when a capacity changes");
    factory::factory_def reordered = def;
    std::swap(reordered.buffers[0], reordered.buffers[1]);
    require(factory::hash_of(reordered) == model_hash,
            "hash_of(factory_def) is canonical (sorted ids)");

    factory::scenario scen;
    scen.seed = 7;
    scen.horizon = 30;
    scen.warmup = 2;
    scen.orders.push_back(factory::order_release{
        .id = factory::order_id{"o2"},
        .product = factory::item_id{"widget"},
        .quantity = 1,
        .release_at = 1});
    scen.orders.push_back(factory::order_release{
        .id = factory::order_id{"o1"},
        .product = factory::item_id{"widget"},
        .quantity = 2,
        .release_at = 0,
        .due = 50,
        .priority = 1});
    const std::string scenario_hash = factory::hash_of(scen);
    require(!scenario_hash.empty() &&
                scenario_hash == factory::hash_of(scen),
            "hash_of(scenario) is non-empty and stable");
    factory::scenario changed_scenario = scen;
    changed_scenario.seed = 8;
    require(factory::hash_of(changed_scenario) != scenario_hash,
            "hash_of(scenario) changes with the seed");
    factory::scenario reordered_scenario = scen;
    std::swap(reordered_scenario.orders[0], reordered_scenario.orders[1]);
    require(factory::hash_of(reordered_scenario) == scenario_hash,
            "hash_of(scenario) is canonical (sorted ids)");

    // run() reports carry both hashes on the valid and invalid paths.
    const factory::run_report ok_report =
        factory::run(def, scen,
                     factory::run_options{.snapshot_interval = 1,
                                          .keep_log = false,
                                          .compute_kpis = false});
    require(ok_report.meta.model_hash == model_hash &&
                ok_report.meta.scenario_hash == scenario_hash,
            "run() populates model_hash/scenario_hash");
    require(ok_report.meta.library_version == "1.0.0",
            "finish() populates meta.library_version with the constant");
    factory::factory_def invalid_def = def;
    invalid_def.buffers[0].capacity = -1;
    const factory::run_report invalid_report =
        factory::run(invalid_def, scen);
    require(invalid_report.meta.status ==
                    factory::run_status::invalid_input &&
                invalid_report.meta.model_hash ==
                    factory::hash_of(invalid_def) &&
                invalid_report.meta.scenario_hash == scenario_hash,
            "run() invalid reports also carry meta hashes");
  }

  // ---- U7: CLI envelope streaming ------------------------------------------
  {
    const std::string envelope5 = make_envelope(
        valid_flow_schematic,
        R"json({"horizonDays":5,"warmupDays":0,"seed":1,"orders":[{"id":"o1","item":"plate","quantity":2,"releaseDay":0,"dueDay":4,"priority":3}],"calendars":[]})json");
    const cli_run_result env_run =
        run_factory_cli(cli_path, "--layout-stdin", &envelope5);
    const cli_run_result env_run_again =
        run_factory_cli(cli_path, "--layout-stdin", &envelope5);
    require(env_run.exit_code == 0 && env_run_again.exit_code == 0,
            "envelope horizon-5 run exits 0");
    require(env_run.stdout_text == env_run_again.stdout_text,
            "envelope run is byte-identical across invocations");
    require(env_run.stderr_text.find("not implemented") ==
                std::string::npos,
            "run mode no longer warns that simulation is unimplemented");
    require(env_run.stderr_text.find("Schematic parsed:") !=
                std::string::npos,
            "run mode keeps the parsed summary on stderr");
    require(count_occurrences(env_run.stdout_text,
                              "\"type\":\"day_snapshot\"") == 5,
            "horizon-5 run emits exactly 5 day_snapshot lines");

    const std::vector<std::string> lines = split_lines(env_run.stdout_text);
    require(!lines.empty(), "envelope run emits events");
    std::uint64_t previous_seq = 0;
    std::int64_t previous_time = 0;
    std::vector<std::int64_t> snapshot_times;
    bool saw_status = false;
    for (std::size_t i = 0; i < lines.size(); ++i) {
      std::uint64_t seq = 0;
      std::int64_t time = 0;
      require(parse_envelope_numbers(lines[i], seq, time),
              "every NDJSON line carries seq/time");
      require(i == 0 || seq > previous_seq,
              "seq strictly increases across the mixed stream");
      require(i == 0 || time >= previous_time,
              "time is non-decreasing across the mixed stream");
      previous_seq = seq;
      previous_time = time;
      if (lines[i].find("\"type\":\"day_snapshot\"") !=
          std::string::npos) {
        snapshot_times.push_back(time);
        require(lines[i].find("\"payload\":{\"buffers\":[") !=
                    std::string::npos &&
                    lines[i].find(",\"resources\":[") !=
                        std::string::npos &&
                    lines[i].find(",\"jobs\":[") != std::string::npos,
                "day_snapshot payload has exactly buffers/resources/jobs");
        std::size_t status_pos = 0;
        while ((status_pos =
                    lines[i].find("\"status\":\"", status_pos)) !=
               std::string::npos) {
          const std::size_t value_begin = status_pos + 10;
          const std::size_t value_end =
              lines[i].find('"', value_begin);
          require(value_end != std::string::npos,
                  "status value is terminated");
          const std::string status =
              lines[i].substr(value_begin, value_end - value_begin);
          require(status == "idle" || status == "busy" ||
                      status == "down" || status == "off_shift",
                  "day_snapshot status strings are valid");
          saw_status = true;
          status_pos = value_end;
        }
      }
    }
    require(saw_status, "day_snapshot lines carry resource statuses");
    require(snapshot_times ==
                std::vector<std::int64_t>{1, 2, 3, 4, 5},
            "day_snapshot lines land at day boundaries 1..5");
    // U8: exactly one trailing run_summary, with non-empty KPI lists
    // (regression guard against shipping compute_kpis=false).
    require(count_occurrences(env_run.stdout_text,
                              "\"type\":\"run_summary\"") == 1,
            "horizon-5 run emits exactly one run_summary");
    require(lines.back().find("\"type\":\"run_summary\"") !=
                std::string::npos,
            "run_summary is the final line of the stream");
    require(lines.back().find("\"products\":[{\"product\":") !=
                std::string::npos &&
                lines.back().find("\"resources\":[{\"resource\":") !=
                    std::string::npos &&
                lines.back().find("\"buffers\":[{\"buffer\":") !=
                    std::string::npos,
            "run_summary KPI lists are non-empty (compute_kpis=true)");
    require(lines.back().find("\"horizonDays\":5") != std::string::npos &&
                lines.back().find("\"warmupDays\":0") != std::string::npos &&
                lines.back().find("\"libraryVersion\":\"1.0.0\"") !=
                    std::string::npos &&
                lines.back().find("\"modelHash\":\"") != std::string::npos &&
                lines.back().find("\"scenarioHash\":\"") !=
                    std::string::npos,
            "run_summary meta carries horizon/warmup/hashes/version");

    // Bare schematic (defaults: horizon 365) shares the first five days
    // with the explicit horizon-5 envelope carrying the same defaults.
    const std::string envelope5_defaults =
        make_envelope(valid_flow_schematic, R"json({"horizonDays":5})json");
    const cli_run_result env_defaults_run =
        run_factory_cli(cli_path, "--layout-stdin", &envelope5_defaults);
    require(env_defaults_run.exit_code == 0,
            "horizon-5 defaults envelope exits 0");
    require(prefix_through_snapshots(valid_run_cli.stdout_text, 5) ==
                prefix_through_snapshots(env_defaults_run.stdout_text, 5),
            "bare run prefix equals explicit horizon-5 defaults run");
    require(count_occurrences(env_defaults_run.stdout_text,
                              "\"type\":\"run_summary\"") == 1,
            "horizon-5 defaults run ends with run_summary after the "
            "shared snapshot prefix");

    // --layout-json accepts the same envelope.
    const std::string layout_args = "--layout-json '" + envelope5 + "'";
    const cli_run_result layout_run =
        run_factory_cli(cli_path, layout_args, nullptr);
    require(layout_run.exit_code == 0 &&
                layout_run.stdout_text == env_run.stdout_text,
            "--layout-json accepts the envelope identically");

    // Invalid scenarios: exit 2 with empty stdout.
    const std::vector<std::string> invalid_scenarios{
        R"json({"horizonDays":0})json",
        R"json({"horizonDays":5,"warmupDays":5})json",
        R"json({"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":1,"releaseDay":5}]})json",
        R"json({"horizonDays":5,"bogus":1})json",
        R"json({"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":0,"releaseDay":0}]})json",
        R"json({"horizonDays":5,"calendars":[{"blockId":"assembler","periodDays":2,"windows":[{"startDay":1,"endDay":1}]}]})json"};
    for (const std::string &scenario_json : invalid_scenarios) {
      const std::string invalid_input =
          make_envelope(valid_flow_schematic, scenario_json);
      const cli_run_result invalid_run =
          run_factory_cli(cli_path, "--layout-stdin", &invalid_input);
      require(invalid_run.exit_code == 2 &&
                  invalid_run.stdout_text.empty() &&
                  invalid_run.stderr_text.find("error:") !=
                      std::string::npos,
              "invalid scenario exits 2 with empty stdout: " +
                  scenario_json);
    }
    const std::string unknown_envelope =
        "{\"schematic\":" + std::string(valid_flow_schematic) +
        ",\"bogus\":1}";
    const cli_run_result unknown_envelope_run =
        run_factory_cli(cli_path, "--layout-stdin", &unknown_envelope);
    require(unknown_envelope_run.exit_code == 2 &&
                unknown_envelope_run.stdout_text.empty(),
            "unknown envelope key exits 2 with empty stdout");

    // --verify is schematic-only: an envelope verifies its schematic and
    // ignores even an invalid scenario section.
    const cli_run_result verify_env_run =
        run_factory_cli(cli_path, "--verify --layout-stdin", &envelope5);
    require(verify_env_run.exit_code == 0 &&
                verify_env_run.stdout_text.find("Schematic verified:") !=
                    std::string::npos,
            "--verify accepts an envelope and verifies the schematic");
    const std::string verify_bad_scenario = make_envelope(
        valid_flow_schematic, R"json({"horizonDays":0})json");
    const cli_run_result verify_bad_run = run_factory_cli(
        cli_path, "--verify --layout-stdin", &verify_bad_scenario);
    require(verify_bad_run.exit_code == 0,
            "--verify ignores the scenario section by contract");

    // Blocked-flow regression through the envelope path.
    const std::string blocked_envelope = make_envelope(
        blocked_flow_schematic, R"json({"horizonDays":5})json");
    const cli_run_result blocked_env_run =
        run_factory_cli(cli_path, "--layout-stdin", &blocked_envelope);
    require(blocked_env_run.exit_code == 1 &&
                blocked_env_run.stdout_text.empty(),
            "blocked-flow envelope run still exits 1 with empty stdout");
  }

  // ---- U8: --diagnostics-json structured stderr ---------------------------
  {
    const cli_run_result blocked_json = run_factory_cli(
        cli_path, "--diagnostics-json --layout-stdin", &blocked_flow);
    require(blocked_json.exit_code == 1 && blocked_json.stdout_text.empty(),
            "diagnostics-json blocked flow still exits 1 with empty stdout");
    require(blocked_json.stderr_text.find("\"severity\":\"error\"") !=
                std::string::npos &&
                blocked_json.stderr_text.find("\"path\":\"$.blocks[1]\"") !=
                    std::string::npos &&
                blocked_json.stderr_text.find("\"blockId\":\"destination\"") !=
                    std::string::npos,
            "diagnostics-json blocked flow attributes the destination block");

    const std::string calendar_source = make_envelope(
        valid_flow_schematic,
        R"json({"horizonDays":5,"calendars":[{"blockId":"source","periodDays":7,"windows":[{"startDay":0,"endDay":5}]}]})json");
    const cli_run_result calendar_json = run_factory_cli(
        cli_path, "--diagnostics-json --layout-stdin", &calendar_source);
    require(calendar_json.exit_code == 2 && calendar_json.stdout_text.empty(),
            "calendar on a source block exits 2");
    require(calendar_json.stderr_text.find(
                    "\"path\":\"$.scenario.calendars[0].blockId\"") !=
                std::string::npos &&
                calendar_json.stderr_text.find("\"blockId\":\"source\"") !=
                    std::string::npos,
            "calendar compile diagnostic is structured with blockId");

    const std::string bad_horizon = make_envelope(
        valid_flow_schematic, R"json({"horizonDays":0})json");
    const cli_run_result bad_horizon_json = run_factory_cli(
        cli_path, "--diagnostics-json --layout-stdin", &bad_horizon);
    require(bad_horizon_json.exit_code == 2 &&
                bad_horizon_json.stderr_text.find(
                    "\"path\":\"$.scenario.horizonDays\"") !=
                    std::string::npos,
            "scenario diagnostics are structured in json mode");

    const cli_run_result verify_json = run_factory_cli(
        cli_path, "--verify --diagnostics-json --layout-stdin",
        &valid_flow_json);
    require(verify_json.exit_code == 0 &&
                verify_json.stdout_text.find("Schematic verified:") !=
                    std::string::npos,
            "--verify success sentence stays on stdout in json mode");

    const std::string envelope5_json = make_envelope(
        valid_flow_schematic, R"json({"horizonDays":5})json");
    const cli_run_result run_json = run_factory_cli(
        cli_path, "--diagnostics-json --layout-stdin", &envelope5_json);
    const cli_run_result run_human =
        run_factory_cli(cli_path, "--layout-stdin", &envelope5_json);
    require(run_json.exit_code == 0 &&
                run_json.stdout_text == run_human.stdout_text,
            "--diagnostics-json does not change the event stream");
  }

  // ---- U11: determinism golden (valid-full, 365 days, seed 1) -------------
  // Pinned FNV-1a 64 hash of the CLI stdout bytes, computed from the
  // current (post push-order-fix) stream; any byte change in the
  // 365-day run -- event order, snapshot contents, payloads -- fails.
  // U8 re-pin: the stream intentionally gains exactly one trailing
  // run_summary record (plus its seq), so the hash changed from
  // b9cea03ad5ce458b to the constant below; all preceding bytes are
  // unchanged (the envelope prefix comparison above pins that).
  {
    const char *golden_testdata = std::getenv("FACTORY_TESTDATA_DIR");
    const std::filesystem::path golden_dir =
        golden_testdata != nullptr
            ? std::filesystem::path(golden_testdata)
            : std::filesystem::path("../../../testdata/schematics");
    const std::filesystem::path golden_schematic =
        golden_dir / "valid-full.json";
    require(std::filesystem::is_regular_file(golden_schematic),
            "golden fixture valid-full.json is present");
    const std::string golden_envelope =
        "{\"schematic\":" + read_file_text(golden_schematic) +
        ",\"scenario\":{\"horizonDays\":365,\"seed\":1}}";
    const cli_run_result golden_first =
        run_factory_cli(cli_path, "--layout-stdin", &golden_envelope);
    const cli_run_result golden_second =
        run_factory_cli(cli_path, "--layout-stdin", &golden_envelope);
    require(golden_first.exit_code == 0 && golden_second.exit_code == 0,
            "golden 365-day runs exit 0");
    require(golden_first.stdout_text == golden_second.stdout_text,
            "golden rerun is byte-identical");
    require(count_occurrences(golden_first.stdout_text,
                              "\"type\":\"day_snapshot\"") == 365,
            "golden run emits exactly 365 day_snapshot lines");
    require(count_occurrences(golden_first.stdout_text,
                              "\"type\":\"run_summary\"") == 1,
            "golden run emits exactly one run_summary (U8)");
    {
      const std::vector<std::string> golden_lines =
          split_lines(golden_first.stdout_text);
      require(!golden_lines.empty() &&
                  golden_lines.back().find("\"type\":\"run_summary\"") !=
                      std::string::npos,
              "golden run_summary is the final line");
      require(golden_lines.back().find("\"horizonDays\":365") !=
                  std::string::npos &&
                  golden_lines.back().find("\"windowStart\":0") !=
                      std::string::npos &&
                  golden_lines.back().find("\"windowEnd\":365") !=
                      std::string::npos,
              "golden run_summary meta/kpis window covers the 365 days");
    }
    require(fnv1a64_hex(golden_first.stdout_text) == "df5e624253927902",
            "golden FNV-1a hash matches the pinned constant (U8: "
            "includes the trailing run_summary record)");
  }

  const char *testdata = std::getenv("FACTORY_TESTDATA_DIR");
  const std::filesystem::path fixture_dir =
      testdata != nullptr
          ? std::filesystem::path(testdata)
          : std::filesystem::path("../../../testdata/schematics");
  require(std::filesystem::is_directory(fixture_dir),
          "shared contract fixtures are present");
  std::size_t fixture_count = 0;
  for (const auto &entry : std::filesystem::directory_iterator(fixture_dir)) {
    if (entry.path().extension() != ".json")
      continue;
    const std::string name = entry.path().filename().string();
    const bool expects_valid = name.rfind("valid-", 0) == 0;
    require(expects_valid || name.rfind("invalid-", 0) == 0,
            "contract fixture filename encodes validity");
    std::ifstream input(entry.path());
    require(static_cast<bool>(input), "contract fixture is readable");
    std::ostringstream text;
    text << input.rdbuf();
    const factory::parse_result<factory::schematic> parsed_fixture =
        factory::parse_schematic(text.str());
    ++fixture_count;
    require(parsed_fixture.value.has_value() == expects_valid,
            "contract fixture matches the shared validity verdict");
  }
  require(fixture_count >= 9, "all shared contract fixtures are exercised");
}
