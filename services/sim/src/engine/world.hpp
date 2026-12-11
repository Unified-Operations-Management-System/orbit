#pragma once

#include <cstdint>
#include <deque>
#include <limits>
#include <model/time.hpp>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace factory::engine {

// ---------------------------------------------------------------------------
// Shared runtime World definition (sole owner: the schematic compiler unit).
//
// `world_spec` is the immutable, compiled description of every per-block
// piece of state that factory_def/scenario cannot carry: source and sink
// emission specs, per-day capacity gates, pending (in-flight) queues, and
// the interned item/block indices the simulation kernel will key on.
//
// A later simulation unit builds its mutable runtime World from a
// world_spec; it must not redefine these shapes. Kernel events carry
// numeric payloads, so string ids from the schematic/model layer are
// interned here to indices at compile time:
//
// - item indices are assigned in first-seen order over the parts of
//   enabled blocks in schematic input order (processor parts intern
//   input before output);
// - block indices are assigned in schematic order over enabled blocks
//   only (disabled blocks compile to nothing and get no index);
// - buffer indices follow buffer creation order and stay aligned with
//   factory_def::buffers (world buffer i describes factory buffer i).
//
// All containers are vectors in compile order. Lookups scan linearly or
// index directly; nothing iterates an unordered container, and no
// ordering here depends on std::hash or a wall clock, so repeated
// compiles of the same schematic produce identical specs.
//
// Time is in days: the compiler sets the scenario time_unit to day, so
// every tick/duration below (source intervals, processing times,
// transport delays) counts days.

using item_index = std::uint32_t;
using block_index = std::uint32_t;
using buffer_index = std::uint32_t;

inline constexpr item_index invalid_item_index{
    std::numeric_limits<item_index>::max()};
inline constexpr block_index invalid_block_index{
    std::numeric_limits<block_index>::max()};
inline constexpr buffer_index invalid_buffer_index{
    std::numeric_limits<buffer_index>::max()};

// Per-day capacity gate for one block. The schematic field
// capacity_per_minute is reinterpreted as a maximum number of units per
// day (the compiler's time unit is the day); the gate lives in the World,
// not in factory_def. `rated_units_per_day` keeps the reinterpreted rate
// exactly; `max_units_per_day` is its integral gate, floored so the gate
// never exceeds the rated rate (a rated rate below 1 therefore gates to
// 0 units/day).
struct daily_gate_spec {
  double rated_units_per_day{0.0};
  std::int64_t max_units_per_day{0};

  friend bool operator==(const daily_gate_spec &, const daily_gate_spec &) =
      default;
};

// One compiled buffer: level/capacity/item state for the runtime World.
// `item` is the restricting item index, or invalid_item_index for an
// unrestricted buffer. `initial_level` seeds the runtime level (the
// explicit buffer part's initial stock, 0 for synthesized buffers).
struct buffer_world_spec {
  block_index block{invalid_block_index};
  std::string buffer_id;
  item_index item{invalid_item_index};
  std::optional<std::int64_t> capacity;
  std::int64_t initial_level{0};
  bool explicit_buffer{false};

  friend bool operator==(const buffer_world_spec &,
                         const buffer_world_spec &) = default;
};

// Source emission spec (World-only; sources have no factory_def entity).
// The source emits `quantity_per_cycle` units of `item` every
// `interval_days` days, subject to the block's daily gate.
struct source_world_spec {
  block_index block{invalid_block_index};
  item_index item{invalid_item_index};
  std::int64_t quantity_per_cycle{1};
  std::int64_t interval_days{1};

  friend bool operator==(const source_world_spec &,
                         const source_world_spec &) = default;
};

// Processor spec (World mirror of the factory_def routing step).
// `scrap_basis_points` is scrap_percent * 100 rounded to the nearest
// basis point (1% = 100 bp), kept as an integer so the runtime scrap
// draw needs no floating point; `yield_fraction` mirrors the step_def
// yield (1 - scrap_percent/100) carried in factory_def.
struct processor_world_spec {
  block_index block{invalid_block_index};
  item_index input_item{invalid_item_index};
  item_index output_item{invalid_item_index};
  std::int64_t processing_days{1};
  std::int32_t scrap_basis_points{0};
  double yield_fraction{1.0};
  buffer_index input_buffer{invalid_buffer_index};
  buffer_index output_buffer{invalid_buffer_index};

  friend bool operator==(const processor_world_spec &,
                         const processor_world_spec &) = default;
};

// Sink spec (World-only; sinks have no factory_def entity). The sink
// consumes up to `quantity_per_cycle` units of `item` per cycle,
// subject to the block's daily gate.
struct sink_world_spec {
  block_index block{invalid_block_index};
  item_index item{invalid_item_index};
  std::int64_t quantity_per_cycle{1};

  friend bool operator==(const sink_world_spec &,
                         const sink_world_spec &) = default;
};

// One in-flight unit batch waiting out a transport delay. The runtime
// pending queue holds these in arrival order; `arrival` is the day tick
// at which the batch becomes available at the destination buffer.
struct pending_item {
  item_index item{invalid_item_index};
  std::int64_t quantity{1};
  time::tick arrival{0};

  friend bool operator==(const pending_item &, const pending_item &) = default;
};

// FIFO queue of in-flight batches for one transport connection. This is
// the pending-queue element type the runtime World instantiates per
// pending_queue_spec.
using pending_queue = std::deque<pending_item>;

// Compiled pending-queue topology for one enabled-enabled connection:
// batches leave `from_buffer` on `from_block`, wait `delay_days` days,
// and arrive at `to_buffer` on `to_block`. `item` is the carried item
// chosen by destination preference, or invalid_item_index when the
// connection carries no determinable item (legacy fallback, see
// engine/compile.hpp).
struct pending_queue_spec {
  std::string connection_id;
  block_index from_block{invalid_block_index};
  block_index to_block{invalid_block_index};
  item_index item{invalid_item_index};
  buffer_index from_buffer{invalid_buffer_index};
  buffer_index to_buffer{invalid_buffer_index};
  time::duration delay_days{1};

  friend bool operator==(const pending_queue_spec &,
                         const pending_queue_spec &) = default;
};

// All compiled specs grouped under one schematic block. A block compiles
// to exactly one block_world_spec (enabled blocks only); `buffers` lists
// the indices of this block's buffers in world_spec::buffers order.
struct block_world_spec {
  block_index index{invalid_block_index};
  std::string id;
  std::string name;
  daily_gate_spec daily_gate;
  std::optional<source_world_spec> source;
  std::optional<processor_world_spec> processor;
  std::optional<sink_world_spec> sink;
  std::vector<buffer_index> buffers;

  friend bool operator==(const block_world_spec &,
                         const block_world_spec &) = default;
};

// The sole shared World specification produced by the compiler.
struct world_spec {
  // Item names by interned index, in first-seen order.
  std::vector<std::string> item_names;
  // Enabled block ids by interned index, in schematic order.
  std::vector<std::string> block_ids;
  // Per-block specs, indexed by block_index.
  std::vector<block_world_spec> blocks;
  // Buffer specs in creation order, aligned with factory_def::buffers.
  std::vector<buffer_world_spec> buffers;
  // Pending queues in connection order (enabled-enabled connections).
  std::vector<pending_queue_spec> pending_queues;

  // Linear lookups over interned names (deterministic, hash-free).
  [[nodiscard]] std::optional<item_index>
  find_item(std::string_view name) const noexcept {
    for (std::size_t i = 0; i < item_names.size(); ++i) {
      if (item_names[i] == name) {
        return static_cast<item_index>(i);
      }
    }
    return std::nullopt;
  }

  [[nodiscard]] std::optional<block_index>
  find_block(std::string_view id) const noexcept {
    for (std::size_t i = 0; i < block_ids.size(); ++i) {
      if (block_ids[i] == id) {
        return static_cast<block_index>(i);
      }
    }
    return std::nullopt;
  }

  [[nodiscard]] const block_world_spec *
  find_block_spec(std::string_view id) const noexcept {
    const auto index = find_block(id);
    if (!index.has_value() || index.value() >= blocks.size()) {
      return nullptr;
    }
    return &blocks[index.value()];
  }

  friend bool operator==(const world_spec &, const world_spec &) = default;
};

} // namespace factory::engine
