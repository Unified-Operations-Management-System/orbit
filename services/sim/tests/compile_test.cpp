#include <api/serialize.hpp>
#include <engine/compile.hpp>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

namespace {

void require(bool condition, std::string_view message) {
  if (!condition) {
    std::cerr << "test failed: " << message << '\n';
    std::exit(EXIT_FAILURE);
  }
}

std::filesystem::path fixture_path(std::string_view name) {
  const char *testdata = std::getenv("FACTORY_TESTDATA_DIR");
  const std::filesystem::path dir =
      testdata != nullptr
          ? std::filesystem::path(testdata)
          : std::filesystem::path("../../../testdata/schematics");
  return dir / std::string(name);
}

std::string read_fixture(std::string_view name) {
  std::ifstream input(fixture_path(name));
  require(static_cast<bool>(input), "contract fixture is readable");
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

factory::schematic parse_fixture(std::string_view name) {
  const auto parsed = factory::parse_schematic(read_fixture(name));
  require(parsed.value.has_value(), "fixture schematic parses");
  return *parsed.value;
}

using factory::engine::compile_options;
using factory::engine::compile_schematic;

const factory::item_def *find_item(const factory::factory_def &factory,
                                   std::string_view id) {
  const auto found = std::find_if(
      factory.items.begin(), factory.items.end(),
      [&](const factory::item_def &item) { return item.id.str() == id; });
  return found == factory.items.end() ? nullptr : &*found;
}

const factory::buffer_def *find_buffer(const factory::factory_def &factory,
                                       std::string_view id) {
  const auto found = std::find_if(
      factory.buffers.begin(), factory.buffers.end(),
      [&](const factory::buffer_def &buffer) {
        return buffer.id.str() == id;
      });
  return found == factory.buffers.end() ? nullptr : &*found;
}

double constant_value(const factory::distribution &dist,
                      std::string_view message) {
  const auto *constant = std::get_if<factory::constant>(&dist);
  require(constant != nullptr, message);
  return constant->value;
}

bool has_error(const factory::engine::compile_result &result) {
  return std::any_of(result.diagnostics.begin(), result.diagnostics.end(),
                     [](const factory::diagnostic &entry) {
                       return entry.sev == factory::severity::error;
                     });
}

std::vector<std::string>
buffer_ids(const factory::factory_def &factory) {
  std::vector<std::string> ids;
  ids.reserve(factory.buffers.size());
  for (const auto &buffer : factory.buffers) {
    ids.push_back(buffer.id.str());
  }
  return ids;
}

std::vector<std::string> item_ids(const factory::factory_def &factory) {
  std::vector<std::string> ids;
  ids.reserve(factory.items.size());
  for (const auto &item : factory.items) {
    ids.push_back(item.id.str());
  }
  return ids;
}

} // namespace

int main() {
  const factory::schematic valid_full = parse_fixture("valid-full.json");
  const compile_options options{.horizon_days = 30,
                                .warmup_days = 5,
                                .seed = 42};

  // ---- valid-full.json -------------------------------------------------
  {
    const auto result = compile_schematic(valid_full, options);
    require(result.value.has_value(), "valid-full compiles");
    require(result.diagnostics.empty(),
            "valid-full compiles without diagnostics");
    const auto &compiled = *result.value;
    const auto &factory = compiled.factory;
    const auto &scenario = compiled.scenario;
    const auto &world = compiled.world;

    require(factory.items.size() == 2, "valid-full has two item defs");
    require(item_ids(factory) ==
                std::vector<std::string>{"ore", "plate"},
            "items intern in first-seen order: ore, plate");
    const auto *ore = find_item(factory, "ore");
    const auto *plate = find_item(factory, "plate");
    require(ore != nullptr && plate != nullptr, "ore and plate exist");
    require(ore->is_raw_material && !ore->is_finished_good,
            "sourced-only ore is raw material");
    require(!plate->is_raw_material && plate->is_finished_good,
            "sunk plate is a finished good");

    require(factory.routings.size() == 1, "valid-full has one routing");
    require(factory.routings[0].product.str() == "plate",
            "routing product is the processor output");
    require(factory.routings[0].steps.size() == 1,
            "routing has one step");
    const auto &step = factory.routings[0].steps[0];
    require(constant_value(step.process_time,
                           "process time is constant") == 3.0,
            "processor step process_time is constant 3");
    require(step.consumes.size() == 1 &&
                step.consumes[0].item.str() == "ore" &&
                step.consumes[0].quantity == 1,
            "step consumes one ore");
    require(step.produces.size() == 1 &&
                step.produces[0].item.str() == "plate" &&
                step.produces[0].quantity == 1,
            "step produces one plate");
    require(std::fabs(step.yield - 0.99) < 1e-12,
            "step yield is 1 - scrap/100");
    require(step.input_buffer.str() == "assembler/in",
            "processor input uses synthesized in buffer");
    require(step.output_buffer.str() == "assembler/buffer",
            "processor output reuses the matching explicit buffer");
    require(step.eligible_resources.size() == 1 &&
                step.eligible_resources[0].str() == "assembler/resource",
            "step runs on the assembler resource");

    require(factory.resources.size() == 1,
            "only the processor block gets a resource");
    require(factory.resources[0].id.str() == "assembler/resource",
            "resource id is <block>/resource");
    require(factory.resources[0].kind == factory::resource_kind::machine &&
                factory.resources[0].units == 1,
            "resource is one machine");
    require(!factory.resources[0].calendar.has_value() &&
                !factory.resources[0].failure.has_value(),
            "resource has no calendar or failure model by default");

    const auto *explicit_buffer = find_buffer(factory, "assembler/buffer");
    require(explicit_buffer != nullptr, "explicit buffer exists");
    require(explicit_buffer->restricted_to.has_value() &&
                explicit_buffer->restricted_to->str() == "plate",
            "explicit buffer is restricted to plate");
    require(explicit_buffer->capacity.has_value() &&
                explicit_buffer->capacity.value() == 10,
            "explicit buffer capacity is carried");
    const auto *in_buffer = find_buffer(factory, "assembler/in");
    require(in_buffer != nullptr, "synthesized in buffer exists");
    require(!in_buffer->capacity.has_value(),
            "synthesized in buffer is unbounded");

    require(scenario.init_state.buffers.size() == 1,
            "one initial buffer entry");
    require(scenario.init_state.buffers[0].buffer.str() ==
                "assembler/buffer" &&
                scenario.init_state.buffers[0].item.str() == "plate" &&
                scenario.init_state.buffers[0].quantity == 2,
            "initial plate stock of 2 is propagated");

    require(factory.transports.size() == 2, "valid-full has two transports");
    require(constant_value(factory.transports[0].travel_time,
                           "first travel time is constant") == 2.0,
            "first transport travels 2 days");
    require(constant_value(factory.transports[1].travel_time,
                           "second travel time is constant") == 3.0,
            "second transport travels 3 days");
    require(factory.transports[0].from.str() == "source/out" &&
                factory.transports[0].to.str() == "assembler/in",
            "ore transport goes from source out to assembler in");
    require(factory.transports[1].from.str() == "assembler/buffer" &&
                factory.transports[1].to.str() == "destination/in",
            "plate transport goes from assembler buffer to destination in");

    require(scenario.seed == 42, "seed is propagated");
    require(scenario.horizon == 30, "horizon is propagated");
    require(scenario.warmup == 5, "warmup is propagated");
    require(scenario.time_unit == factory::time::time_unit::day,
            "compiled scenario time unit is day");

    require(world.item_names ==
                std::vector<std::string>{"ore", "plate"},
            "world items intern in first-seen order");
    require(world.block_ids ==
                std::vector<std::string>{"source", "assembler",
                                         "destination"},
            "world blocks intern in schematic order");
    require(world.blocks.size() == 3, "world has one entry per block");
    require(world.buffers.size() == factory.buffers.size(),
            "world buffers align with factory buffers");
    require(world.pending_queues.size() == 2,
            "world has one pending queue per transport");

    const auto *source_spec = world.find_block_spec("source");
    require(source_spec != nullptr && source_spec->source.has_value(),
            "source block carries a source spec");
    require(source_spec->source->item ==
                    world.find_item("ore").value(),
            "source spec item is ore");
    require(source_spec->source->quantity_per_cycle == 2 &&
                source_spec->source->interval_days == 4,
            "source spec emission is carried");

    const auto *assembler_spec = world.find_block_spec("assembler");
    require(assembler_spec != nullptr &&
                assembler_spec->processor.has_value(),
            "assembler carries a processor spec");
    require(assembler_spec->processor->scrap_basis_points == 100,
            "1 percent scrap is 100 basis points");
    require(assembler_spec->processor->processing_days == 3,
            "processor spec processing time is carried");
    require(assembler_spec->daily_gate.rated_units_per_day == 45.0 &&
                assembler_spec->daily_gate.max_units_per_day == 45,
            "capacityPerMinute is reinterpreted as a daily gate");

    const auto *destination_spec = world.find_block_spec("destination");
    require(destination_spec != nullptr &&
                destination_spec->sink.has_value(),
            "destination carries a sink spec");
    require(destination_spec->sink->item ==
                world.find_item("plate").value(),
            "sink spec item is plate");

    require(world.pending_queues[0].delay_days == 2 &&
                world.pending_queues[0].item ==
                    world.find_item("ore").value(),
            "first pending queue carries ore with a 2-day delay");
    require(world.pending_queues[1].delay_days == 3 &&
                world.pending_queues[1].item ==
                    world.find_item("plate").value(),
            "second pending queue carries plate with a 3-day delay");
  }

  // ---- processor without a buffer part: both buffers synthesized -------
  {
    factory::schematic no_buffer = valid_full;
    auto &parts = no_buffer.blocks[1].config.parts;
    parts.erase(std::remove_if(parts.begin(), parts.end(),
                               [](const auto &part) {
                                 return std::holds_alternative<
                                     factory::schematic_block_config::
                                         buffer_part>(part);
                               }),
                parts.end());
    const auto result = compile_schematic(no_buffer, options);
    require(result.value.has_value(),
            "processor without buffer part compiles");
    const auto &factory = result.value->factory;
    require(factory.routings.size() == 1, "routing still compiled");
    const auto &step = factory.routings[0].steps[0];
    require(step.input_buffer.str() == "assembler/in" &&
                step.output_buffer.str() == "assembler/out",
            "both processor buffers are synthesized in/out");
    const auto *out_buffer = find_buffer(factory, "assembler/out");
    require(out_buffer != nullptr &&
                !out_buffer->capacity.has_value() &&
                out_buffer->restricted_to.has_value() &&
                out_buffer->restricted_to->str() == "plate",
            "synthesized out buffer is unbounded and restricted to plate");
    require(result.value->scenario.init_state.buffers.empty(),
            "no buffer part means no initial stock entry");
  }

  // ---- disabled block compiles to nothing ------------------------------
  {
    factory::schematic disabled = valid_full;
    disabled.blocks[1].config.enabled = false; // assembler
    const auto result = compile_schematic(
        disabled,
        compile_options{.horizon_days = 10, .warmup_days = 0, .seed = 7});
    require(result.value.has_value(), "disabled-block schematic compiles");
    const auto &factory = result.value->factory;
    const auto &world = result.value->world;
    require(factory.resources.empty(),
            "disabled processor block produces no resource");
    require(factory.routings.empty(),
            "disabled processor block produces no routing");
    require(factory.buffers.empty(),
            "disabled block produces no buffer");
    require(factory.transports.empty(),
            "connections to a disabled block produce no transport");
    require(world.blocks.size() == 2,
            "disabled block produces no world entry");
    require(world.find_block("assembler") == std::nullopt,
            "disabled block is not interned");
    require(world.pending_queues.empty(),
            "disabled block produces no pending queue");
    require(result.value->scenario.init_state.buffers.empty(),
            "disabled block produces no initial stock");
  }

  // ---- legacy schematic: no parts, delayTicks default ------------------
  {
    const factory::schematic legacy = parse_fixture("valid-legacy.json");
    require(legacy.blocks[0].config.parts.empty(),
            "legacy fixture blocks have no parts");
    require(legacy.connections.size() == 1 &&
                legacy.connections[0].delay_ticks == 1,
            "legacy connection delay defaults to 1");
    const auto result = compile_schematic(
        legacy,
        compile_options{.horizon_days = 10, .warmup_days = 0, .seed = 1});
    require(result.value.has_value(), "legacy schematic compiles");
    require(result.diagnostics.empty(),
            "legacy schematic compiles without diagnostics");
    const auto &factory = result.value->factory;
    const auto &world = result.value->world;
    require(factory.items.empty(), "legacy schematic has no items");
    require(factory.routings.empty() && factory.resources.empty(),
            "legacy schematic has no routings or resources");
    require(factory.transports.size() == 1,
            "legacy connection compiles to one transport");
    require(constant_value(factory.transports[0].travel_time,
                           "legacy travel time is constant") == 1.0,
            "legacy transport keeps the default 1-day delay");
    require(factory.transports[0].from.str() == "source/out" &&
                factory.transports[0].to.str() == "destination/in",
            "legacy transport uses synthesized in/out buffers");
    require(world.blocks.size() == 2,
            "enabled legacy blocks still get world entries");
    require(!world.blocks[0].source.has_value() &&
                !world.blocks[0].processor.has_value() &&
                !world.blocks[0].sink.has_value(),
            "legacy world entries carry no part specs");
    require(world.blocks[0].daily_gate.max_units_per_day == 60,
            "legacy block daily gate is carried");
    require(world.pending_queues.size() == 1 &&
                world.pending_queues[0].delay_days == 1 &&
                world.pending_queues[0].item ==
                    factory::engine::invalid_item_index,
            "legacy pending queue keeps the default delay, no item");
    require(result.value->scenario.horizon == 10,
            "legacy horizon is propagated");
  }

  // ---- valid-minimal: one part-less block, no connections --------------
  {
    const factory::schematic minimal =
        parse_fixture("valid-minimal.json");
    const auto result = compile_schematic(
        minimal,
        compile_options{.horizon_days = 3, .warmup_days = 1, .seed = 9});
    require(result.value.has_value(), "valid-minimal compiles");
    require(result.value->factory.items.empty() &&
                result.value->factory.transports.empty() &&
                result.value->factory.buffers.empty(),
            "valid-minimal compiles to empty factory entities");
    require(result.value->world.blocks.size() == 1,
            "valid-minimal keeps its single world block");
  }

  // ---- horizon / warmup validation -------------------------------------
  {
    const auto zero_horizon = compile_schematic(
        valid_full,
        compile_options{.horizon_days = 0, .warmup_days = 0, .seed = 1});
    require(!zero_horizon.value.has_value() && has_error(zero_horizon),
            "horizonDays=0 is a compile error");

    const auto equal_warmup = compile_schematic(
        valid_full,
        compile_options{.horizon_days = 5, .warmup_days = 5, .seed = 1});
    require(!equal_warmup.value.has_value() && has_error(equal_warmup),
            "warmupDays == horizonDays is a compile error");

    const auto past_warmup = compile_schematic(
        valid_full,
        compile_options{.horizon_days = 5, .warmup_days = 6, .seed = 1});
    require(!past_warmup.value.has_value() && has_error(past_warmup),
            "warmupDays > horizonDays is a compile error");

    const auto negative_warmup = compile_schematic(
        valid_full,
        compile_options{.horizon_days = 5, .warmup_days = -1, .seed = 1});
    require(!negative_warmup.value.has_value() &&
                has_error(negative_warmup),
            "negative warmupDays is a compile error");
  }

  // ---- determinism of internment ---------------------------------------
  {
    const factory::schematic again = parse_fixture("valid-full.json");
    const auto first = compile_schematic(valid_full, options);
    const auto second = compile_schematic(again, options);
    const auto third = compile_schematic(valid_full, options);
    require(first.value.has_value() && second.value.has_value() &&
                third.value.has_value(),
            "repeated compiles succeed");
    require(first.value->world == second.value->world,
            "same schematic text compiles to an identical world spec");
    require(first.value->world == third.value->world,
            "recompiling the same schematic is identical");
    require(item_ids(first.value->factory) ==
                item_ids(second.value->factory),
            "factory item order is deterministic");
    require(buffer_ids(first.value->factory) ==
                buffer_ids(second.value->factory),
            "factory buffer order is deterministic");
    require(first.value->world.item_names ==
                second.value->world.item_names,
            "world item interning order is deterministic");
    require(first.value->world.block_ids ==
                second.value->world.block_ids,
            "world block interning order is deterministic");
  }
}
