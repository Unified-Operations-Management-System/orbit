#pragma once

#include <api/serialize.hpp>
#include <cstdint>
#include <engine/world.hpp>
#include <model/factory_def.hpp>
#include <model/scenario.hpp>
#include <model/schematic.hpp>
#include <model/time.hpp>

namespace factory::engine {

// Stage-1 schematic compiler: schematic -> {factory_def, scenario,
// world_spec}.
//
// Mapping summary (see compile.cpp for the exact rules):
// - distinct items of enabled blocks -> item_def, interned in
//   first-seen part order; is_raw_material when the item is only ever
//   sourced (never produced by a processor), is_finished_good when sunk;
// - buffer parts -> buffer_def "<block>/buffer" plus an init_state entry
//   carrying the initial stock;
// - processor parts -> one routing/step pair reusing the block buffer
//   when its item matches the processor input/output, else synthesized
//   unbounded "<block>/in" / "<block>/out" buffers; scrap becomes the
//   step yield;
// - processor blocks -> one machine resource "<block>/resource";
// - connections -> transports between the producer out/buffer and the
//   consumer in/buffer for the carried item (destination acceptance is
//   preferred, mirroring verify.cpp), plus a World pending queue;
// - source/sink parts and the per-day capacity gate live only in the
//   World spec;
// - disabled blocks compile to nothing: no items, buffers, resources,
//   routings, transports, pending queues, or world entry.
//
// The scenario built here already uses the C++ model fields; scenario
// JSON/wire parsing is a later unit. Time is days (time_unit::day):
// horizon/warmup below are day counts. Factory calendar semantics are
// defined in model/time.hpp (half-open [start, end) windows within the
// period; a down/off window overrides a working window); compiled
// resources carry no calendar or failure model by default.
struct compile_options {
  // Require > 0: the scenario default horizon of 0 is never propagated.
  time::tick horizon_days{0};
  time::tick warmup_days{0};
  std::uint64_t seed{1};
};

struct compiled_schematic {
  ::factory::factory_def factory;
  ::factory::scenario scenario;
  world_spec world;
};

// Same shape as parse_result: `value` is set unless an error-severity
// diagnostic is present; warnings (e.g. a material-incompatible
// connection that still compiles to a fallback transport) keep it.
using compile_result = parse_result<compiled_schematic>;

[[nodiscard]] compile_result
compile_schematic(const schematic &model, compile_options options = {});

} // namespace factory::engine
