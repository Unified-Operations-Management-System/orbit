#include <engine/blocks.hpp>

#include <algorithm>
#include <kernel/kernel.hpp>
#include <stdexcept>
#include <utility>

namespace factory::engine {
namespace {

[[nodiscard]] const block_world_spec &
spec_ref_for(const runtime_world &world, block_index block) {
  if (world.spec == nullptr || block >= world.spec->blocks.size()) {
    throw std::invalid_argument("block_adapter: block index out of range");
  }
  return world.spec->blocks[block];
}

[[nodiscard]] sim::kernel::sim_time
at_least_one_day(std::int64_t days) noexcept {
  return days < 1 ? sim::kernel::sim_time{1}
                  : static_cast<sim::kernel::sim_time>(days);
}

} // namespace

// ---------------------------------------------------------------------------
// runtime_world
// ---------------------------------------------------------------------------

runtime_world::runtime_world(const compiled_schematic &compiled)
    : runtime_world(compiled.world, compiled.factory, compiled.scenario.seed) {}

runtime_world::runtime_world(const world_spec &spec_in,
                             const factory_def &factory_in,
                             std::uint64_t seed_in)
    : spec(&spec_in), factory(&factory_in), seed(seed_in) {
  buffers.resize(spec->buffers.size());
  for (std::size_t i = 0; i < spec->buffers.size(); ++i) {
    const std::int64_t initial = spec->buffers[i].initial_level;
    for (std::int64_t n = 0; n < initial; ++n) {
      buffers[i].units.push_back(
          runtime_unit{.item = spec->buffers[i].item, .job_number = 0});
    }
  }
  const std::size_t block_count = spec->blocks.size();
  pending_by_block.resize(block_count);
  calendars.assign(block_count, std::nullopt);
  manual_on_shift.assign(block_count, true);
  sink_consumed.assign(block_count, 0);
  kernel_ids.assign(block_count,
                    std::numeric_limits<sim::kernel::block_id>::max());

  for (const resource_def &resource : factory->resources) {
    if (!resource.calendar.has_value()) {
      continue;
    }
    const std::string &id = resource.id.str();
    constexpr std::string_view suffix = "/resource";
    if (id.size() <= suffix.size() ||
        id.substr(id.size() - suffix.size()) != suffix) {
      continue;
    }
    const std::string prefix = id.substr(0, id.size() - suffix.size());
    if (const auto block = spec->find_block(prefix);
        block.has_value() && block.value() < calendars.size()) {
      calendars[block.value()] = resource.calendar;
    }
  }
}

void runtime_world::add_order(order_id id, item_index item,
                              std::int64_t quantity, time::tick release_day,
                              std::optional<time::tick> due) {
  if (spec == nullptr || item >= spec->item_names.size()) {
    throw std::invalid_argument("runtime_world::add_order: unknown item");
  }
  if (quantity < 0) {
    throw std::invalid_argument("runtime_world::add_order: negative quantity");
  }
  orders.push_back(runtime_order{.id = std::move(id),
                                 .item = item,
                                 .quantity = quantity,
                                 .remaining = quantity,
                                 .release_day = release_day,
                                 .due = due,
                                 .released = false});
}

void runtime_world::add_order(const order_release &release) {
  const auto item =
      spec != nullptr ? spec->find_item(release.product.str()) : std::nullopt;
  if (!item.has_value()) {
    throw std::invalid_argument("runtime_world::add_order: unknown item");
  }
  add_order(release.id, item.value(), release.quantity, release.release_at,
            release.due);
}

void runtime_world::set_calendar(block_index block, calendar cal) {
  if (block >= calendars.size()) {
    throw std::invalid_argument("runtime_world::set_calendar: bad block");
  }
  calendars[block] = std::move(cal);
}

void runtime_world::set_calendar(const std::string &block_id, calendar cal) {
  const auto block =
      spec != nullptr ? spec->find_block(block_id) : std::nullopt;
  if (!block.has_value()) {
    throw std::invalid_argument("runtime_world::set_calendar: unknown block");
  }
  set_calendar(block.value(), std::move(cal));
}

void runtime_world::set_on_shift(block_index block, bool on) {
  if (block >= manual_on_shift.size()) {
    throw std::invalid_argument("runtime_world::set_on_shift: bad block");
  }
  manual_on_shift[block] = on;
}

bool runtime_world::is_on_shift(block_index block, time::tick tick) const {
  if (block >= calendars.size()) {
    return true;
  }
  if (!calendars[block].has_value()) {
    return block < manual_on_shift.size() ? manual_on_shift[block] : true;
  }
  const calendar &cal = calendars[block].value();
  if (cal.period <= 0) {
    return true;
  }
  time::tick offset = tick % cal.period;
  if (offset < 0) {
    offset += cal.period;
  }
  for (const shift_window &window : cal.windows) {
    if (offset >= window.start && offset < window.end) {
      return true;
    }
  }
  return false;
}

job_id runtime_world::make_job_id(std::uint64_t number) {
  return job_id{"job-" + std::to_string(number)};
}

void runtime_world::note_job_order(std::uint64_t number, order_id order) {
  if (number != 0 && !order.empty()) {
    _job_orders.insert_or_assign(number, std::move(order));
  }
}

order_id runtime_world::job_order(std::uint64_t number) const {
  const auto found = _job_orders.find(number);
  return found == _job_orders.end() ? order_id{} : found->second;
}

std::int64_t runtime_world::pending_count(block_index block,
                                          item_index item) const noexcept {
  if (block >= pending_by_block.size()) {
    return 0;
  }
  std::int64_t count = 0;
  for (const runtime_unit &unit : pending_by_block[block]) {
    if (unit.item == item) {
      ++count;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// block_adapter
// ---------------------------------------------------------------------------

block_adapter::block_adapter(runtime_world &world, block_index block,
                             recorder *recorder, rng scrap_stream)
    : _world(&world), _block(block), _spec(spec_ref_for(world, block)),
      _recorder(recorder), _scrap_rng(scrap_stream) {}

block_adapter::block_adapter(runtime_world &world, block_index block,
                             recorder *recorder)
    : block_adapter(world, block, recorder,
                    rng::for_stream(world.seed, block, stream_kind::scrap)) {}

const buffer_world_spec &
block_adapter::buffer_spec(buffer_index buffer) const noexcept {
  return _world->spec->buffers[buffer];
}

std::int64_t block_adapter::gate_remaining() const noexcept {
  const std::int64_t remaining =
      _spec.daily_gate.max_units_per_day - _gate_used_today;
  return remaining < 0 ? 0 : remaining;
}

std::int64_t block_adapter::sink_quota_remaining() const noexcept {
  if (!_spec.sink.has_value()) {
    return 0;
  }
  const std::int64_t remaining =
      _spec.sink->quantity_per_cycle - _sink_used_today;
  return remaining < 0 ? 0 : remaining;
}

step_id block_adapter::processor_step_id() const {
  const std::string wanted = _spec.id + "/step";
  if (_world->factory != nullptr) {
    for (const routing_def &routing : _world->factory->routings) {
      for (const step_def &step : routing.steps) {
        if (step.id.str() == wanted) {
          return step.id;
        }
      }
    }
  }
  return step_id{wanted};
}

resource_id block_adapter::processor_resource_id() const {
  return resource_id{_spec.id + "/resource"};
}

buffer_id block_adapter::sink_buffer_id() const {
  if (_spec.sink.has_value()) {
    for (const buffer_index buffer : _spec.buffers) {
      if (buffer < _world->spec->buffers.size() &&
          _world->spec->buffers[buffer].item == _spec.sink->item) {
        return buffer_id{_world->spec->buffers[buffer].buffer_id};
      }
    }
  }
  if (!_spec.buffers.empty()) {
    const buffer_index buffer = _spec.buffers.front();
    if (buffer < _world->spec->buffers.size()) {
      return buffer_id{_world->spec->buffers[buffer].buffer_id};
    }
  }
  return buffer_id{_spec.id + "/buffer"};
}

item_id block_adapter::item_name_of(item_index item) const {
  if (_world->spec != nullptr && item < _world->spec->item_names.size()) {
    return item_id{_world->spec->item_names[item]};
  }
  return item_id{""};
}

void block_adapter::emit(sim::kernel::context &ctx, log_payload payload) {
  if (_recorder == nullptr) {
    return;
  }
  log_record record{};
  record.time = ctx.now();
  record.paylod = std::move(payload);
  _recorder->on_record(record);
}

void block_adapter::emit_stock_changed(sim::kernel::context &ctx,
                                       buffer_index buffer, item_index item,
                                       std::int64_t delta,
                                       std::int64_t level) {
  emit(ctx, stock_changed{buffer_id{buffer_spec(buffer).buffer_id},
                          item_name_of(item), delta, level});
}

void block_adapter::emit_job_moved(sim::kernel::context &ctx,
                                   std::uint64_t job_number,
                                   buffer_index from, buffer_index to) {
  emit(ctx, job_moved{runtime_world::make_job_id(job_number),
                      buffer_id{buffer_spec(from).buffer_id},
                      buffer_id{buffer_spec(to).buffer_id}});
}

std::uint64_t block_adapter::ensure_job_number(runtime_unit &unit) {
  if (unit.job_number == 0) {
    unit.job_number = _world->assign_job_number();
  }
  return unit.job_number;
}

std::optional<buffer_index>
block_adapter::accepting_buffer(item_index item) const {
  for (const buffer_index buffer : _spec.buffers) {
    if (buffer >= _world->spec->buffers.size()) {
      continue;
    }
    const buffer_world_spec &bspec = _world->spec->buffers[buffer];
    if (bspec.item != invalid_item_index && bspec.item != item) {
      continue;
    }
    if (bspec.capacity.has_value() &&
        _world->buffer_level(buffer) >= bspec.capacity.value()) {
      continue;
    }
    return buffer;
  }
  return std::nullopt;
}

std::int64_t block_adapter::count_in_buffer(buffer_index buffer,
                                            item_index item) const noexcept {
  if (buffer >= _world->buffers.size()) {
    return 0;
  }
  std::int64_t count = 0;
  for (const runtime_unit &unit : _world->buffers[buffer].units) {
    if (unit.item == item) {
      ++count;
    }
  }
  return count;
}

std::int64_t
block_adapter::count_in_pending(item_index item) const noexcept {
  return _world->pending_count(_block, item);
}

bool block_adapter::take_from_buffer(buffer_index buffer, item_index item,
                                     bool any_item, runtime_unit &out) {
  if (buffer >= _world->buffers.size()) {
    return false;
  }
  std::deque<runtime_unit> &units = _world->buffers[buffer].units;
  for (std::size_t i = 0; i < units.size(); ++i) {
    if (any_item || units[i].item == item) {
      out = units[i];
      units.erase(units.begin() + static_cast<std::ptrdiff_t>(i));
      return true;
    }
  }
  return false;
}

bool block_adapter::take_from_pending(item_index item, bool any_item,
                                      runtime_unit &out) {
  if (_block >= _world->pending_by_block.size()) {
    return false;
  }
  std::deque<runtime_unit> &pending = _world->pending_by_block[_block];
  for (std::size_t i = 0; i < pending.size(); ++i) {
    if (any_item || pending[i].item == item) {
      out = pending[i];
      pending.erase(pending.begin() + static_cast<std::ptrdiff_t>(i));
      return true;
    }
  }
  return false;
}

void block_adapter::release_due_orders(sim::kernel::context &ctx,
                                       time::tick up_to) {
  if (!_spec.sink.has_value()) {
    return;
  }
  std::vector<std::size_t> due;
  for (std::size_t i = 0; i < _world->orders.size(); ++i) {
    const runtime_order &order = _world->orders[i];
    if (!order.released && order.item == _spec.sink->item &&
        order.release_day <= up_to) {
      due.push_back(i);
    }
  }
  std::sort(due.begin(), due.end(), [this](std::size_t lhs, std::size_t rhs) {
    const runtime_order &a = _world->orders[lhs];
    const runtime_order &b = _world->orders[rhs];
    if (a.release_day != b.release_day) {
      return a.release_day < b.release_day;
    }
    if (a.id.str() != b.id.str()) {
      return a.id.str() < b.id.str();
    }
    return lhs < rhs;
  });
  for (const std::size_t index : due) {
    runtime_order &order = _world->orders[index];
    order.released = true;
    emit(ctx, order_released{order.id, item_name_of(order.item),
                             order.quantity});
  }
}

void block_adapter::consume_by_sink(sim::kernel::context &ctx,
                                    const runtime_unit &unit,
                                    bool count_gate) {
  ++_sink_used_today;
  if (count_gate) {
    ++_gate_used_today;
  }
  if (_block < _world->sink_consumed.size()) {
    ++_world->sink_consumed[_block];
  }
  // Earliest open released order for this item, FIFO by
  // (release_day, order id).
  std::optional<std::size_t> best;
  for (std::size_t i = 0; i < _world->orders.size(); ++i) {
    const runtime_order &order = _world->orders[i];
    if (!order.released || !order.open() || order.item != unit.item) {
      continue;
    }
    if (!best.has_value()) {
      best = i;
      continue;
    }
    const runtime_order &current = _world->orders[best.value()];
    if (order.release_day < current.release_day ||
        (order.release_day == current.release_day &&
         order.id.str() < current.id.str())) {
      best = i;
    }
  }
  if (!best.has_value()) {
    return;
  }
  runtime_order &order = _world->orders[best.value()];
  --order.remaining;
  if (order.remaining == 0) {
    const bool late = order.due.has_value() && ctx.now() > order.due.value();
    emit(ctx, order_completed{order.id, order.quantity, late});
  }
}

void block_adapter::start_processing(sim::kernel::context &ctx,
                                     runtime_unit unit) {
  const std::uint64_t job = ensure_job_number(unit);
  emit(ctx, step_started{runtime_world::make_job_id(job),
                         processor_step_id(), processor_resource_id()});
  const std::int64_t processing =
      std::max<std::int64_t>(1, _spec.processor->processing_days);
  _busy = true;
  _busy_job = job;
  _busy_finish = ctx.now() + processing;
  ctx.schedule_self(processing, static_cast<sim::kernel::event_kind>(block_event::complete),
                    sim::kernel::payload{job, 0},
                    sim::kernel::schedule_options{
                        .prio = sim::kernel::priority::completion,
                        .chan = completion_channel});
}

void block_adapter::finish_current_job(sim::kernel::context &ctx) {
  const std::uint64_t job = _busy_job;
  const processor_world_spec &proc = _spec.processor.value();
  const std::uint64_t draw = _scrap_rng.next_u64();
  std::uint64_t basis = 0;
  if (proc.scrap_basis_points > 0) {
    basis = static_cast<std::uint64_t>(proc.scrap_basis_points);
  }
  if (basis > 10'000) {
    basis = 10'000;
  }
  const bool scrap = basis > 0 && (draw % 10'000) < basis;
  emit(ctx, step_finished{runtime_world::make_job_id(job),
                          processor_step_id(), processor_resource_id(),
                          scrap ? 0 : 1, scrap ? 1 : 0});
  _busy = false;
  _busy_job = 0;
  _busy_finish = 0;
  if (!scrap) {
    allocate_unit(ctx, runtime_unit{.item = proc.output_item,
                                    .job_number = job});
  }
  // Freed processor immediately pulls the next input (FIFO), silently:
  // stock_out is a DAY-pull signal only.
  do_processor_pull(ctx, false);
}

void block_adapter::allocate_unit(sim::kernel::context &ctx,
                                  runtime_unit unit) {
  // (1) own processor
  if (_spec.processor.has_value() && !_busy && !_suspended && _on_shift &&
      unit.item == _spec.processor->input_item) {
    start_processing(ctx, unit);
    return;
  }
  // (2) own buffer
  if (const auto buffer = accepting_buffer(unit.item);
      buffer.has_value()) {
    _world->buffers[buffer.value()].units.push_back(unit);
    emit_stock_changed(ctx, buffer.value(), unit.item, 1,
                       _world->buffer_level(buffer.value()));
    return;
  }
  // (3) own sink, up to today's remaining quota
  if (_spec.sink.has_value() && unit.item == _spec.sink->item &&
      sink_quota_remaining() > 0) {
    consume_by_sink(ctx, unit, false);
    return;
  }
  // (4) own pending queue: never dropped
  if (_block < _world->pending_by_block.size()) {
    _world->pending_by_block[_block].push_back(unit);
  }
}

void block_adapter::retry_pending_to_buffers(sim::kernel::context &ctx) {
  if (_block >= _world->pending_by_block.size()) {
    return;
  }
  std::deque<runtime_unit> &pending = _world->pending_by_block[_block];
  std::size_t i = 0;
  while (i < pending.size()) {
    const runtime_unit unit = pending[i];
    if (const auto buffer = accepting_buffer(unit.item);
        buffer.has_value()) {
      pending.erase(pending.begin() + static_cast<std::ptrdiff_t>(i));
      _world->buffers[buffer.value()].units.push_back(unit);
      emit_stock_changed(ctx, buffer.value(), unit.item, 1,
                         _world->buffer_level(buffer.value()));
    } else {
      ++i;
    }
  }
}

void block_adapter::init(sim::kernel::context &ctx) {
  _on_shift = _world->is_on_shift(_block, ctx.now());
  release_due_orders(ctx, ctx.now());
  ctx.schedule_self(1, static_cast<sim::kernel::event_kind>(block_event::day),
                    {}, sim::kernel::schedule_options{
                            .prio = sim::kernel::priority::system,
                            .chan = sim::kernel::no_channel});
}

void block_adapter::finish(sim::kernel::context &ctx) { (void)ctx; }

void block_adapter::handle(sim::kernel::context &ctx,
                           const sim::kernel::event &e) {
  const auto kind = static_cast<block_event>(e.kind);
  if (kind == block_event::day) {
    handle_day(ctx);
  } else if (kind == block_event::complete) {
    handle_complete(ctx, e);
  } else if (kind == block_event::arrive) {
    handle_arrive(ctx, e);
  }
}

void block_adapter::handle_complete(sim::kernel::context &ctx,
                                    const sim::kernel::event &e) {
  if (!_spec.processor.has_value() || !_busy || e.data.a != _busy_job) {
    return;
  }
  finish_current_job(ctx);
}

void block_adapter::handle_arrive(sim::kernel::context &ctx,
                                  const sim::kernel::event &e) {
  const item_index item = e.data.a > std::numeric_limits<item_index>::max()
                              ? invalid_item_index
                              : static_cast<item_index>(e.data.a);
  std::optional<std::size_t> found;
  // Exact arrival-day match first (batches with different delays can
  // overtake each other in the FIFO); among same-day batches the
  // kernel's seq order matches send order.
  for (std::size_t i = 0; i < _world->in_flights.size(); ++i) {
    const in_flight_batch &batch = _world->in_flights[i];
    if (batch.to_block == _block && batch.item == item &&
        batch.arrival == ctx.now()) {
      found = i;
      break;
    }
  }
  if (!found.has_value()) {
    for (std::size_t i = 0; i < _world->in_flights.size(); ++i) {
      const in_flight_batch &batch = _world->in_flights[i];
      if (batch.to_block == _block && batch.item == item) {
        found = i;
        break;
      }
    }
  }
  if (!found.has_value()) {
    for (std::uint64_t n = 0; n < e.data.b; ++n) {
      allocate_unit(ctx, runtime_unit{.item = item, .job_number = 0});
    }
    return;
  }
  const in_flight_batch batch =
      _world->in_flights[found.value()];
  _world->in_flights.erase(_world->in_flights.begin() +
                           static_cast<std::ptrdiff_t>(found.value()));
  for (runtime_unit unit : batch.units) {
    const std::uint64_t job = ensure_job_number(unit);
    emit_job_moved(ctx, job, batch.from_buffer, batch.to_buffer);
    allocate_unit(ctx, unit);
  }
}

void block_adapter::handle_day(sim::kernel::context &ctx) {
  const sim::kernel::sim_time now = ctx.now();
  _gate_used_today = 0;
  _sink_used_today = 0;

  // Start-of-day snapshot (per buffer/item and per pending item).
  std::vector<buffer_snapshot> buffer_snaps;
  for (const buffer_index buffer : _spec.buffers) {
    if (buffer >= _world->buffers.size()) {
      continue;
    }
    for (const runtime_unit &unit : _world->buffers[buffer].units) {
      const auto entry = std::find_if(
          buffer_snaps.begin(), buffer_snaps.end(),
          [buffer, &unit](const buffer_snapshot &snap) {
            return snap.buffer == buffer && snap.item == unit.item;
          });
      if (entry == buffer_snaps.end()) {
        buffer_snaps.push_back(buffer_snapshot{buffer, unit.item, 1});
      } else {
        ++entry->remaining;
      }
    }
  }
  std::vector<pending_snapshot> pending_snaps;
  if (_block < _world->pending_by_block.size()) {
    for (const runtime_unit &unit : _world->pending_by_block[_block]) {
      const auto entry = std::find_if(
          pending_snaps.begin(), pending_snaps.end(),
          [&unit](const pending_snapshot &snap) {
            return snap.item == unit.item;
          });
      if (entry == pending_snaps.end()) {
        pending_snaps.push_back(pending_snapshot{unit.item, 1});
      } else {
        ++entry->remaining;
      }
    }
  }

  // Calendar / shift evaluation (processor resource only).
  if (_spec.processor.has_value()) {
    const bool new_on = _world->is_on_shift(_block, now);
    if (new_on != _on_shift) {
      _on_shift = new_on;
      emit(ctx, resource_shift{processor_resource_id(), new_on});
      if (!new_on && _busy) {
        ctx.cancel(completion_channel);
        _suspended_remaining = std::max<std::int64_t>(
            0, static_cast<std::int64_t>(_busy_finish - now));
        _suspended_job = _busy_job;
        _suspended = true;
        _busy = false;
        _busy_job = 0;
        _busy_finish = 0;
      }
    }
    if (_on_shift && _suspended) {
      const std::uint64_t job = _suspended_job;
      const std::int64_t remaining = _suspended_remaining;
      _suspended = false;
      _suspended_job = 0;
      _suspended_remaining = 0;
      _busy = true;
      _busy_job = job;
      if (remaining <= 0) {
        finish_current_job(ctx);
      } else {
        _busy_finish = now + remaining;
        ctx.schedule_self(
            remaining, static_cast<sim::kernel::event_kind>(block_event::complete),
            sim::kernel::payload{job, 0},
            sim::kernel::schedule_options{
                .prio = sim::kernel::priority::completion,
                .chan = completion_channel});
      }
    }
  }

  do_transport_pulls(ctx, buffer_snaps, pending_snaps);
  retry_pending_to_buffers(ctx);
  do_processor_pull(ctx, true);
  do_sink_pull(ctx);
  do_source_emission(ctx);

  ctx.schedule_self(1, static_cast<sim::kernel::event_kind>(block_event::day),
                    {}, sim::kernel::schedule_options{
                            .prio = sim::kernel::priority::system,
                            .chan = sim::kernel::no_channel});
}

void block_adapter::do_transport_pulls(
    sim::kernel::context &ctx, std::vector<buffer_snapshot> &buffer_snaps,
    std::vector<pending_snapshot> &pending_snaps) {
  if (_world->spec == nullptr) {
    return;
  }
  for (const pending_queue_spec &queue : _world->spec->pending_queues) {
    if (queue.from_block != _block) {
      continue;
    }
    if (queue.to_block >= _world->kernel_ids.size() ||
        queue.to_block == invalid_block_index) {
      continue;
    }
    const sim::kernel::block_id target = _world->kernel_ids[queue.to_block];
    if (target == std::numeric_limits<sim::kernel::block_id>::max()) {
      continue;
    }

    std::deque<runtime_unit> pulled;

    // Buffer first, limited to the snapshot entry for this buffer/item.
    for (;;) {
      if (gate_remaining() <= 0) {
        break;
      }
      buffer_snapshot *entry = nullptr;
      for (buffer_snapshot &snap : buffer_snaps) {
        if (snap.buffer == queue.from_buffer && snap.remaining > 0 &&
            (queue.item == invalid_item_index ||
             snap.item == queue.item)) {
          entry = &snap;
          break;
        }
      }
      if (entry == nullptr) {
        break;
      }
      runtime_unit unit{};
      if (!take_from_buffer(queue.from_buffer, entry->item, false, unit)) {
        entry->remaining = 0;
        break;
      }
      entry->remaining -= 1;
      ++_gate_used_today;
      const std::uint64_t job = ensure_job_number(unit);
      emit_stock_changed(ctx, queue.from_buffer, unit.item, -1,
                         _world->buffer_level(queue.from_buffer));
      emit_job_moved(ctx, job, queue.from_buffer, queue.to_buffer);
      pulled.push_back(unit);
    }

    // Then pending, limited to the snapshot entry for the carried item.
    for (;;) {
      if (gate_remaining() <= 0) {
        break;
      }
      pending_snapshot *entry = nullptr;
      for (pending_snapshot &snap : pending_snaps) {
        if (snap.remaining > 0 &&
            (queue.item == invalid_item_index ||
             snap.item == queue.item)) {
          entry = &snap;
          break;
        }
      }
      if (entry == nullptr) {
        break;
      }
      runtime_unit unit{};
      if (!take_from_pending(entry->item, false, unit)) {
        entry->remaining = 0;
        break;
      }
      entry->remaining -= 1;
      ++_gate_used_today;
      const std::uint64_t job = ensure_job_number(unit);
      emit_job_moved(ctx, job, queue.from_buffer, queue.to_buffer);
      pulled.push_back(unit);
    }

    if (pulled.empty()) {
      continue;
    }
    const item_index batch_item =
        queue.item != invalid_item_index ? queue.item : pulled.front().item;
    const sim::kernel::sim_time delay = at_least_one_day(queue.delay_days);
    _world->in_flights.push_back(in_flight_batch{
        .to_block = queue.to_block,
        .item = batch_item,
        .from_buffer = queue.from_buffer,
        .to_buffer = queue.to_buffer,
        .arrival = ctx.now() + delay,
        .units = pulled});
    ctx.schedule(target, delay,
                 static_cast<sim::kernel::event_kind>(block_event::arrive),
                 sim::kernel::payload{static_cast<std::uint64_t>(batch_item),
                                      static_cast<std::uint64_t>(pulled.size())},
                 sim::kernel::schedule_options{
                     .prio = sim::kernel::priority::arrival,
                     .chan = sim::kernel::no_channel});
  }
}

void block_adapter::do_processor_pull(sim::kernel::context &ctx,
                                      bool emit_stock_out) {
  if (!_spec.processor.has_value() || _busy || _suspended || !_on_shift) {
    return;
  }
  const processor_world_spec &proc = _spec.processor.value();
  const bool in_buffer =
      count_in_buffer(proc.input_buffer, proc.input_item) > 0;
  const bool in_pending = count_in_pending(proc.input_item) > 0;
  const buffer_id input_id =
      (proc.input_buffer < _world->spec->buffers.size())
          ? buffer_id{buffer_spec(proc.input_buffer).buffer_id}
          : buffer_id{_spec.id + "/in"};
  if (!in_buffer && !in_pending) {
    if (emit_stock_out) {
      emit(ctx, stock_out{input_id, item_name_of(proc.input_item), 1});
    }
    return;
  }
  runtime_unit unit{};
  if (in_buffer) {
    if (!take_from_buffer(proc.input_buffer, proc.input_item, false, unit)) {
      return;
    }
    emit_stock_changed(ctx, proc.input_buffer, proc.input_item, -1,
                       _world->buffer_level(proc.input_buffer));
  } else if (!take_from_pending(proc.input_item, false, unit)) {
    return;
  }
  start_processing(ctx, unit);
}

void block_adapter::do_sink_pull(sim::kernel::context &ctx) {
  if (!_spec.sink.has_value()) {
    return;
  }
  release_due_orders(ctx, ctx.now());
  const sink_world_spec &sink = _spec.sink.value();
  const std::int64_t quota_at_entry = sink_quota_remaining();
  if (quota_at_entry <= 0) {
    return;
  }
  std::int64_t open_demand = 0;
  for (const runtime_order &order : _world->orders) {
    if (order.released && order.open() && order.item == sink.item) {
      open_demand += order.remaining;
    }
  }
  std::int64_t available = count_in_pending(sink.item);
  for (const buffer_index buffer : _spec.buffers) {
    available += count_in_buffer(buffer, sink.item);
  }

  for (;;) {
    if (sink_quota_remaining() <= 0 || gate_remaining() <= 0) {
      break;
    }
    runtime_unit unit{};
    bool took = false;
    buffer_index took_from = invalid_buffer_index;
    for (const buffer_index buffer : _spec.buffers) {
      if (take_from_buffer(buffer, sink.item, false, unit)) {
        took = true;
        took_from = buffer;
        break;
      }
    }
    if (!took && !take_from_pending(sink.item, false, unit)) {
      break;
    }
    if (took) {
      emit_stock_changed(ctx, took_from, sink.item, -1,
                         _world->buffer_level(took_from));
    }
    consume_by_sink(ctx, unit, true);
  }

  if (open_demand > 0) {
    const std::int64_t desired = std::min(quota_at_entry, open_demand);
    if (available < desired) {
      emit(ctx, stock_out{sink_buffer_id(), item_name_of(sink.item),
                          desired - available});
    }
  }
}

void block_adapter::do_source_emission(sim::kernel::context &ctx) {
  if (!_spec.source.has_value()) {
    return;
  }
  const source_world_spec &source = _spec.source.value();
  const std::int64_t interval = std::max<std::int64_t>(1, source.interval_days);
  const std::int64_t now = static_cast<std::int64_t>(ctx.now());
  if (now < 0 || now % interval != 0) {
    return;
  }
  const order_id push_order{"push-" + item_name_of(source.item).str()};
  for (std::int64_t n = 0; n < source.quantity_per_cycle; ++n) {
    if (gate_remaining() <= 0) {
      break;
    }
    ++_gate_used_today;
    const std::uint64_t job = _world->assign_job_number();
    _world->note_job_order(job, push_order);
    emit(ctx, job_created{runtime_world::make_job_id(job), push_order, 1});
    allocate_unit(ctx, runtime_unit{.item = source.item, .job_number = job});
  }
}

std::vector<sim::kernel::block_id>
install_blocks(sim::kernel::kernel &kernel, runtime_world &world,
               recorder *recorder) {
  if (world.spec == nullptr) {
    throw std::invalid_argument("install_blocks: world has no spec");
  }
  world.kernel_ids.assign(
      world.spec->blocks.size(),
      std::numeric_limits<sim::kernel::block_id>::max());
  std::vector<sim::kernel::block_id> ids;
  ids.reserve(world.spec->blocks.size());
  for (std::size_t i = 0; i < world.spec->blocks.size(); ++i) {
    auto adapter = std::make_unique<block_adapter>(
        world, static_cast<block_index>(i), recorder);
    const sim::kernel::block_id id = kernel.add_block(std::move(adapter));
    world.kernel_ids[i] = id;
    ids.push_back(id);
  }
  return ids;
}

} // namespace factory::engine
