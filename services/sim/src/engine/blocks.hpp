#pragma once

#include <cstdint>
#include <deque>
#include <engine/compile.hpp>
#include <engine/recorder.hpp>
#include <engine/rng.hpp>
#include <kernel/block.hpp>
#include <kernel/event.hpp>
#include <map>
#include <model/factory_def.hpp>
#include <model/ids.hpp>
#include <model/log.hpp>
#include <model/time.hpp>
#include <optional>
#include <string>
#include <vector>

namespace sim::kernel {
class kernel;
}

namespace factory::engine {

// Kernel block adapters: one `block_adapter` per compiled (enabled)
// schematic block, holding that block's parts' runtime state on top of
// the shared mutable `runtime_world` below. The immutable specs live in
// engine/world.hpp (single definition home for `world_spec`); this
// header is the single home for the *runtime* World built from a spec.
//
// Time is days (time_unit::day, see engine/compile.hpp): kernel event
// times are day ticks. Inter-block delays (processing, transport) are
// always >= 1 day.
//
// Daily cycle (per block, event kind `day`, priority system, scheduled
// self every 1 day from init):
//   1. reset per-day gate/sink counters; take the start-of-day snapshot
//      of buffer levels and pending counts used by transport pulls;
//   2. evaluate the resource calendar (processor blocks only): emit
//      `resource_shift` on transitions; an off-shift transition cancels
//      a busy processor job (generation bump on its completion channel)
//      and suspends it with its remaining days; the first on-shift day
//      resumes it (remaining 0 completes immediately that day);
//   3. transport pulls for each outgoing connection, in spec order,
//      up to the block's remaining daily gate, from the from-buffer
//      snapshot first and then the pending snapshot, scheduled to the
//      target block as `arrive` (priority arrival, delay = the
//      connection delay, payload {item_index, quantity}); units created
//      later today are not in the snapshot and never transport today;
//   4. retry pending units into any buffer that now has space;
//   5. processor pull: an idle on-shift processor takes one unit from
//      its input buffer (else its pending queue) and schedules
//      `complete` (priority completion, cancellable channel 0) after
//      `processing_days` days. The same pull (without `stock_out`)
//      runs whenever a completion frees the processor, so buffered
//      input is never leapfrogged by a later arrival;
//   6. sink pull (after releasing due orders): consume up to the sink
//      per-day quota from buffers first, then pending;
//   7. source emission when day % interval_days == 0, up to the
//      remaining daily gate;
//   8. reschedule the next `day` (the kernel end_time bounds the run).
//
// Allocation of a unit entering a block (source emission, processor
// completion output, transport arrival), in order:
//   (1) own processor, if idle, on-shift, and item == processor input:
//       start the job immediately;
//   (2) first own buffer accepting the item with level < capacity;
//   (3) own sink, if quota remains today;
//   (4) own per-item pending queue (units are never dropped).
// `stock_changed` is emitted per unit entering/leaving a buffer with
// delta +/-1 and the absolute level after the move.
//
// `stock_out` is emitted only for unmet demand, never for overflow:
//   - processor: at the daily pull, an idle on-shift processor with no
//     input unit in its input buffer or pending queue (shortfall 1);
//   - sink: at the daily pull, when released open-order demand for the
//     sink item (capped by the remaining daily quota) exceeds the units
//     available in buffers plus pending (shortfall = the difference).
// Buffer-full overflow goes to pending and emits no `stock_out`.
// A sink with no open orders consumes up to quota without `stock_out`.
//
// The daily gate (`daily_gate_spec::max_units_per_day`) counts, per
// day: transport pulls out, source-emitted units, and units consumed
// by the daily sink pull. Direct allocation-time sink consumption of
// an arriving/completing/emitted unit counts against the sink quota
// but not the gate (the unit was already counted when it was emitted,
// transported, or produced).
//
// Job identity: one unit is one job. Job numbers come sequentially
// from the runtime World counter (rendered "job-<n>", starting at 1).
// Source-created units emit `job_created` with the standing push order
// "push-<item>" and no order completion is ever tied to them. The
// World records that push order by job number (`note_job_order` /
// `job_order`) so day snapshots can stamp source-created jobs with
// "push-<item>" wherever the unit currently sits (buffer, pending,
// in-flight, or in-process); jobs with no recorded order (initial
// stock) keep an empty snapshot order. Processor output keeps the
// input unit's job number. Units that have
// no job number yet (initial buffer stock) are assigned one lazily on
// first use (transport send or step start). `job_moved` is emitted on
// transport send (from/to buffer ids of the connection) and again on
// arrival; the in-flight batch (job numbers) is carried in the World
// because the arrive payload is pinned to {item_index, quantity}.
// Step id is the compiled factory step id ("<block>/step"); resource
// id is "<block>/resource".
//
// Scrap: each completion draws once from the block's scrap RNG stream
// (`rng::for_stream(seed, block_index, stream_kind::scrap)`) as
// `next_u64() % 10000 < scrap_basis_points`; a scrap unit vanishes and
// `step_finished` reports good/scrap 0/1 (or 1/0), counted by the
// recorder. No other record type is emitted by these adapters
// (in particular no step_interrupted on off-shift cancels).

enum class block_event : sim::kernel::event_kind {
  day = 1,
  complete = 2,
  arrive = 3,
};

inline constexpr sim::kernel::channel completion_channel = 0;

struct runtime_unit {
  item_index item{invalid_item_index};
  std::uint64_t job_number{0}; // 0 = not yet assigned

  friend bool operator==(const runtime_unit &, const runtime_unit &) =
      default;
};

struct runtime_buffer {
  std::deque<runtime_unit> units; // FIFO; level == units.size()

  [[nodiscard]] std::int64_t level() const noexcept {
    return static_cast<std::int64_t>(units.size());
  }
};

// One in-flight transport batch between send and arrival, held in the
// World so arrivals can recover per-unit job numbers.
struct in_flight_batch {
  block_index to_block{invalid_block_index};
  item_index item{invalid_item_index};
  buffer_index from_buffer{invalid_buffer_index};
  buffer_index to_buffer{invalid_buffer_index};
  time::tick arrival{0};
  std::deque<runtime_unit> units; // in send order
};

struct runtime_order {
  order_id id;
  item_index item{invalid_item_index};
  std::int64_t quantity{0};  // original quantity
  std::int64_t remaining{0}; // open quantity
  time::tick release_day{0};
  std::optional<time::tick> due;
  bool released{false};

  [[nodiscard]] bool open() const noexcept { return remaining > 0; }
};

// Mutable runtime World built from a compiled bundle. Buffers are
// aligned with world_spec::buffers; initial levels seed each buffer's
// unit queue (job numbers unassigned). Calendars are taken from the
// factory_def resources ("<block>/resource") when present and can be
// overridden per block (tests / later command handling).
class runtime_world {
public:
  explicit runtime_world(const compiled_schematic &compiled);
  runtime_world(const world_spec &spec, const factory_def &factory,
                std::uint64_t seed);

  // Seed an open scenario order (release_day may be in the future; the
  // sink block owning the item emits order_released when due).
  void add_order(order_id id, item_index item, std::int64_t quantity,
                 time::tick release_day,
                 std::optional<time::tick> due = std::nullopt);
  void add_order(const order_release &release);

  // Calendar / manual shift control. With a calendar, on-shift follows
  // [start, end) windows within the period (a tick is on iff some
  // working window covers tick % period; period <= 0 means always on).
  // Without a calendar the manual flag (default on) is used.
  void set_calendar(block_index block, calendar cal);
  void set_calendar(const std::string &block_id, calendar cal);
  void set_on_shift(block_index block, bool on);
  [[nodiscard]] bool is_on_shift(block_index block, time::tick tick) const;

  [[nodiscard]] std::uint64_t assign_job_number() noexcept {
    return _next_job_number++;
  }
  [[nodiscard]] static job_id make_job_id(std::uint64_t number);

  // Push-order registry: source emission records the standing
  // "push-<item>" order for each job it creates; `job_order` returns
  // it (empty order_id when the job has no recorded order, e.g.
  // initial-stock jobs). Lookup only -- never iterated -- so snapshot
  // ordering stays deterministic.
  void note_job_order(std::uint64_t number, order_id order);
  [[nodiscard]] order_id job_order(std::uint64_t number) const;

  [[nodiscard]] std::int64_t
  buffer_level(buffer_index buffer) const noexcept {
    if (buffer >= buffers.size()) {
      return 0;
    }
    return buffers[buffer].level();
  }
  [[nodiscard]] std::int64_t pending_count(block_index block,
                                           item_index item) const noexcept;
  [[nodiscard]] std::int64_t
  pending_total(block_index block) const noexcept {
    if (block >= pending_by_block.size()) {
      return 0;
    }
    return static_cast<std::int64_t>(pending_by_block[block].size());
  }
  [[nodiscard]] std::int64_t
  sink_consumed_total(block_index block) const noexcept {
    if (block >= sink_consumed.size()) {
      return 0;
    }
    return sink_consumed[block];
  }

  const world_spec *spec{nullptr};
  const factory_def *factory{nullptr};
  std::uint64_t seed{1};
  std::vector<runtime_buffer> buffers;
  std::vector<std::deque<runtime_unit>> pending_by_block;
  std::deque<in_flight_batch> in_flights;
  std::vector<runtime_order> orders;
  std::vector<std::optional<calendar>> calendars;
  std::vector<bool> manual_on_shift;
  std::vector<std::int64_t> sink_consumed;
  std::vector<sim::kernel::block_id> kernel_ids;

private:
  std::uint64_t _next_job_number{1};
  std::map<std::uint64_t, order_id> _job_orders;
};

// One kernel adapter per enabled block. Constructor-injected with the
// shared World, its block index, the Recorder (may be nullptr to drop
// records), and optionally a pre-built scrap stream; by default the
// scrap stream is rng::for_stream(world.seed, block_index, scrap).
class block_adapter final : public sim::kernel::block {
public:
  block_adapter(runtime_world &world, block_index block, recorder *recorder,
                rng scrap_stream);

  block_adapter(runtime_world &world, block_index block, recorder *recorder);

  void init(sim::kernel::context &ctx) override;
  void handle(sim::kernel::context &ctx, const sim::kernel::event &e) override;
  void finish(sim::kernel::context &ctx) override;

  [[nodiscard]] std::size_t channel_count() const noexcept override {
    return _spec.processor.has_value() ? 1 : 0;
  }

  [[nodiscard]] block_index block_index_value() const noexcept {
    return _block;
  }
  [[nodiscard]] bool processor_busy() const noexcept { return _busy; }
  [[nodiscard]] bool processor_suspended() const noexcept {
    return _suspended;
  }
  [[nodiscard]] bool on_shift() const noexcept { return _on_shift; }

private:
  struct buffer_snapshot {
    buffer_index buffer{invalid_buffer_index};
    item_index item{invalid_item_index};
    std::int64_t remaining{0};
  };
  struct pending_snapshot {
    item_index item{invalid_item_index};
    std::int64_t remaining{0};
  };

  runtime_world *_world;
  block_index _block;
  const block_world_spec &_spec;
  recorder *_recorder;
  rng _scrap_rng;

  bool _on_shift{true};
  bool _busy{false};
  std::uint64_t _busy_job{0};
  time::tick _busy_finish{0};
  bool _suspended{false};
  std::uint64_t _suspended_job{0};
  std::int64_t _suspended_remaining{0};
  std::int64_t _gate_used_today{0};
  std::int64_t _sink_used_today{0};

  // helpers (definitions in blocks.cpp)
  [[nodiscard]] const buffer_world_spec &
  buffer_spec(buffer_index buffer) const noexcept;
  [[nodiscard]] std::int64_t gate_remaining() const noexcept;
  [[nodiscard]] std::int64_t sink_quota_remaining() const noexcept;
  [[nodiscard]] step_id processor_step_id() const;
  [[nodiscard]] resource_id processor_resource_id() const;
  [[nodiscard]] buffer_id sink_buffer_id() const;
  [[nodiscard]] item_id item_name_of(item_index item) const;

  void emit(sim::kernel::context &ctx, log_payload payload);
  void emit_stock_changed(sim::kernel::context &ctx, buffer_index buffer,
                          item_index item, std::int64_t delta,
                          std::int64_t level);
  void emit_job_moved(sim::kernel::context &ctx, std::uint64_t job_number,
                      buffer_index from, buffer_index to);

  std::uint64_t ensure_job_number(runtime_unit &unit);

  // buffer / pending primitives
  [[nodiscard]] std::optional<buffer_index>
  accepting_buffer(item_index item) const;
  [[nodiscard]] std::int64_t count_in_buffer(buffer_index buffer,
                                             item_index item) const noexcept;
  [[nodiscard]] std::int64_t count_in_pending(item_index item) const noexcept;
  bool take_from_buffer(buffer_index buffer, item_index item, bool any_item,
                        runtime_unit &out);
  bool take_from_pending(item_index item, bool any_item, runtime_unit &out);

  void release_due_orders(sim::kernel::context &ctx, time::tick up_to);
  void consume_by_sink(sim::kernel::context &ctx, const runtime_unit &unit,
                       bool count_gate);

  void start_processing(sim::kernel::context &ctx, runtime_unit unit);
  void finish_current_job(sim::kernel::context &ctx);
  void allocate_unit(sim::kernel::context &ctx, runtime_unit unit);
  void retry_pending_to_buffers(sim::kernel::context &ctx);

  void handle_day(sim::kernel::context &ctx);
  void handle_complete(sim::kernel::context &ctx,
                       const sim::kernel::event &e);
  void handle_arrive(sim::kernel::context &ctx,
                     const sim::kernel::event &e);

  void do_transport_pulls(
      sim::kernel::context &ctx, std::vector<buffer_snapshot> &buffer_snaps,
      std::vector<pending_snapshot> &pending_snaps);
  void do_processor_pull(sim::kernel::context &ctx, bool emit_stock_out);
  void do_sink_pull(sim::kernel::context &ctx);
  void do_source_emission(sim::kernel::context &ctx);
};

// Create one adapter per block in world.spec->blocks (in order) and
// add them to the kernel. Returns the kernel block ids in block_index
// order (also stored in world.kernel_ids). The kernel must not have
// started yet.
[[nodiscard]] std::vector<sim::kernel::block_id>
install_blocks(sim::kernel::kernel &kernel, runtime_world &world,
               recorder *recorder);

} // namespace factory::engine
