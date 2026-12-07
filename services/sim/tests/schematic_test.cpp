#include <api/serialize.hpp>
#include <api/verify.hpp>

#include <arguments.hpp>

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string_view>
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
