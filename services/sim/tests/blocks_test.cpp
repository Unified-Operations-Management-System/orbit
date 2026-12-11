#include <engine/blocks.hpp>
#include <engine/compile.hpp>
#include <kernel/kernel.hpp>

#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

namespace {

void require(bool condition, std::string_view message) {
  if (!condition) {
    std::cerr << "test failed: " << message << '\n';
    std::exit(EXIT_FAILURE);
  }
}

using factory::schematic_block_config;
namespace engine = factory::engine;
using engine::block_index;
using engine::buffer_index;
using engine::item_index;

schematic_block_config::source_part src_part(std::string item,
                                             std::int64_t qty,
                                             std::int64_t interval) {
  return {.item = std::move(item),
          .quantity_per_cycle = qty,
          .interval_ticks = interval};
}
schematic_block_config::processor_part proc_part(std::string in,
                                                 std::string out,
                                                 std::int64_t ticks,
                                                 double scrap) {
  return {.input_item = std::move(in),
          .output_item = std::move(out),
          .processing_ticks = ticks,
          .scrap_percent = scrap};
}
schematic_block_config::buffer_part buf_part(std::string item,
                                             std::int64_t capacity,
                                             std::int64_t initial) {
  return {.item = std::move(item),
          .capacity = capacity,
          .initial_stock = initial};
}
schematic_block_config::sink_part sink_part(std::string item,
                                            std::int64_t qty) {
  return {.item = std::move(item), .quantity_per_cycle = qty};
}

factory::schematic_block make_block(
    std::string id, double capacity,
    std::vector<schematic_block_config::part> parts, bool enabled = true) {
  factory::schematic_block block;
  block.id = id;
  block.name = id;
  block.config.capacity_per_minute = capacity;
  block.config.enabled = enabled;
  block.config.parts = std::move(parts);
  return block;
}

factory::schematic make_schematic(
    std::vector<factory::schematic_block> blocks,
    std::vector<factory::schematic_connection> connections = {}) {
  factory::schematic model;
  model.blocks = std::move(blocks);
  model.connections = std::move(connections);
  return model;
}

engine::compiled_schematic compile_or_die(const factory::schematic &model,
                                          std::int64_t horizon,
                                          std::uint64_t seed) {
  const auto result =
      engine::compile_schematic(model, engine::compile_options{
                                           .horizon_days = horizon,
                                           .warmup_days = 0,
                                           .seed = seed});
  require(result.value.has_value(), "test schematic compiles");
  return *result.value;
}

sim::kernel::kernel_config kernel_config_for(std::int64_t end_time) {
  sim::kernel::kernel_config config{};
  config.end_time = end_time;
  return config;
}

// Declaration order matters: the kernel (which owns the adapters that
// point at the world) is destroyed first, then recorder, world, and
// finally the compiled bundle the world references.
struct Rig {
  engine::compiled_schematic compiled;
  engine::runtime_world world;
  engine::recorder rec;
  sim::kernel::kernel kernel;

  Rig(const factory::schematic &model, std::int64_t horizon,
      std::uint64_t seed)
      : compiled(compile_or_die(model, horizon, seed)), world(compiled),
        rec(engine::recorder_options{}),
        kernel(kernel_config_for(horizon)) {
    const auto ids = engine::install_blocks(kernel, world, &rec);
    require(ids.size() == world.spec->blocks.size(),
            "one kernel block per compiled block");
  }

  void run_until(std::int64_t t) { kernel.run_until(t); }
  void finish() {
    const auto result = kernel.finish();
    require(result.reason == sim::kernel::stop_reason::end_time,
            "kernel run ends at end_time");
  }
};

template <typename T>
std::vector<std::pair<std::int64_t, T>>
records_of(const engine::recorder &rec) {
  std::vector<std::pair<std::int64_t, T>> out;
  for (const factory::log_record &record : rec.log()) {
    if (const auto *value = std::get_if<T>(&record.paylod)) {
      out.emplace_back(static_cast<std::int64_t>(record.time), *value);
    }
  }
  return out;
}

template <typename T>
std::vector<std::int64_t> times_of(const engine::recorder &rec) {
  std::vector<std::int64_t> times;
  for (const auto &[time, value] : records_of<T>(rec)) {
    (void)value;
    times.push_back(time);
  }
  return times;
}

std::vector<std::pair<std::int64_t, std::int64_t>>
series_points(const engine::recorder &rec, const std::string &buffer,
              const std::string &item) {
  std::vector<std::pair<std::int64_t, std::int64_t>> points;
  const auto *series = rec.find_series(factory::buffer_id{buffer},
                                       factory::item_id{item});
  if (series == nullptr) {
    return points;
  }
  for (const engine::stock_point &point : series->points) {
    points.emplace_back(static_cast<std::int64_t>(point.time), point.level);
  }
  return points;
}

buffer_index buffer_named(const Rig &rig, const std::string &id) {
  for (std::size_t i = 0; i < rig.world.spec->buffers.size(); ++i) {
    if (rig.world.spec->buffers[i].buffer_id == id) {
      return static_cast<buffer_index>(i);
    }
  }
  require(false, "named buffer exists");
  return 0;
}

item_index item_named(const Rig &rig, const std::string &name) {
  const auto item = rig.world.spec->find_item(name);
  require(item.has_value(), "named item exists");
  return item.value();
}

using points_t = std::vector<std::pair<std::int64_t, std::int64_t>>;

} // namespace

int main() {
  // ---- source -> buffer -> sink in one block ---------------------------
  {
    auto model = make_schematic({make_block(
        "cell", 60,
        {src_part("widget", 2, 3), buf_part("widget", 10, 0),
         sink_part("widget", 1)})});
    Rig rig(model, 10, 1);
    rig.run_until(10);
    rig.finish();

    // Emissions on days 3, 6, 9 (2 units each); sink pulls 1/day from
    // the buffer starting the day after each emission lands.
    const points_t expected{{3, 1}, {3, 2}, {4, 1}, {5, 0}, {6, 1},
                            {6, 2}, {7, 1}, {8, 0}, {9, 1}, {9, 2}, {10, 1}};
    require(series_points(rig.rec, "cell/buffer", "widget") == expected,
            "source/buffer/sink stock series over 10 days");
    const auto created = records_of<factory::job_created>(rig.rec);
    require(created.size() == 6, "six source jobs created");
    for (const auto &[time, job] : created) {
      (void)time;
      require(job.order.str() == "push-widget",
              "source jobs carry the standing push order");
      require(job.quantity == 1, "one unit per source job");
    }
    require(rig.world.job_order(1).str() == "push-widget",
            "world records the push order for snapshot stamping");
    require(rig.world.job_order(999).empty(),
            "unrecorded jobs have no snapshot push order");
    require(rig.world.sink_consumed_total(0) == 5, "sink consumed five units");
    require(rig.world.buffer_level(buffer_named(rig, "cell/buffer")) == 1,
            "final buffer level is one");
    require(rig.rec.counts().stockout_events == 0,
            "no stock_out without processor or open orders");
  }

  // ---- processor timing + transport delay ------------------------------
  {
    auto model = make_schematic(
        {make_block("src", 60, {src_part("ore", 1, 1)}),
         make_block("proc", 60,
                    {proc_part("ore", "plate", 3, 0.0),
                     buf_part("plate", 10, 0)}),
         make_block("dst", 60, {sink_part("plate", 10)})},
        {factory::schematic_connection{.id = "c1",
                                       .from = "src",
                                       .to = "proc",
                                       .delay_ticks = 2},
         factory::schematic_connection{.id = "c2",
                                       .from = "proc",
                                       .to = "dst",
                                       .delay_ticks = 2}});
    Rig rig(model, 11, 1);
    rig.run_until(11);
    rig.finish();

    // Job 1: emitted day 1, transported day 2, arrives/starts day 4,
    // completes day 4+3=7, transported day 8 (start-of-day snapshot),
    // arrives day 10, sunk by the day-11 pull. The freed processor
    // pulls buffered job 2 on day 7 (FIFO, no leapfrog by the day-7
    // arrival), so job 2 completes day 10.
    const auto started = records_of<factory::step_started>(rig.rec);
    require(started.size() == 3 && started[0].first == 4 &&
                started[0].second.job.str() == "job-1" &&
                started[1].first == 7 &&
                started[1].second.job.str() == "job-2" &&
                started[2].first == 10,
            "steps start on arrival, then FIFO from the input buffer");
    require(started.front().second.step.str() == "proc/step",
            "step id is the compiled processor step");
    require(started.front().second.resource.str() == "proc/resource",
            "resource id is <block>/resource");
    const auto finished = records_of<factory::step_finished>(rig.rec);
    require(finished.size() == 2 && finished[0].first == 7 &&
                finished[1].first == 10,
            "step finishes processing_ticks after start");
    require(finished[0].second.good == 1 && finished[0].second.scrap == 0,
            "zero scrap yields good output");
    require(series_points(rig.rec, "proc/buffer", "plate") ==
                points_t{{7, 1}, {8, 0}, {10, 1}, {11, 0}},
            "processor output buffer series follows completion+pull days");
    require(series_points(rig.rec, "dst/in", "plate") ==
                points_t{{10, 1}, {11, 0}},
            "output arrives delay_ticks after the transport pull day");
    const auto moved = records_of<factory::job_moved>(rig.rec);
    std::int64_t send_day8 = 0;
    std::int64_t arrive_day10 = 0;
    for (const auto &[time, move] : moved) {
      if (move.from.str() == "proc/buffer" && move.to.str() == "dst/in") {
        if (time == 8) {
          ++send_day8;
        }
        if (time == 10) {
          ++arrive_day10;
        }
      }
    }
    require(send_day8 == 1, "plate is pulled the day after completion");
    require(arrive_day10 == 1, "plate arrives two days after the pull");
  }

  // ---- scrap: exact pinned count, identical on rerun -------------------
  std::int64_t scrap_good = -1;
  {
    const auto run_scrap = [](std::int64_t &good, std::int64_t &scrap) {
      auto model = make_schematic({make_block(
          "proc", 60,
          {proc_part("ore", "plate", 1, 50.0), buf_part("ore", 2000, 1000)})});
      Rig rig(model, 2000, 42);
      rig.run_until(2000);
      rig.finish();
      require(rig.rec.counts().steps_started == 1000, "1000 steps started");
      require(rig.rec.counts().steps_finished == 1000,
              "1000 steps finished");
      good = rig.rec.counts().good_quantity;
      scrap = rig.rec.counts().scrap_quantity;
    };
    std::int64_t scrap = -1;
    run_scrap(scrap_good, scrap);
    std::int64_t good2 = -1;
    std::int64_t scrap2 = -1;
    run_scrap(good2, scrap2);
    require(good2 == scrap_good && scrap2 == scrap,
            "scrap outcome is identical on rerun");
    require(scrap_good + scrap == 1000, "good plus scrap covers every job");
    // Pinned for seed 42, block 0 scrap stream, one
    // next_u64() % 10000 < 5000 draw per completion.
    require(scrap_good == 488 && scrap == 512,
            "scrap count matches the pinned deterministic value");
  }

  // ---- off-shift mid-process: cancel and resume ------------------------
  {
    auto model = make_schematic({make_block(
        "proc", 60,
        {proc_part("ore", "plate", 5, 0.0), buf_part("ore", 10, 1)})});
    Rig rig(model, 7, 1);
    // Working days are offsets 0,1,2,4,5,6 of a 7-day period; day 3 off.
    rig.world.set_calendar(0, factory::calendar{.period = 7,
                                                .windows = {{0, 3}, {4, 7}}});
    rig.run_until(7);
    rig.finish();

    require(times_of<factory::step_started>(rig.rec) ==
                std::vector<std::int64_t>{1},
            "step starts day 1");
    // Without the off day it would finish day 6; the cancel at day 3
    // (3 days remaining) resumes day 4 and finishes day 7.
    require(times_of<factory::step_finished>(rig.rec) ==
                std::vector<std::int64_t>{7},
            "step completes only after resuming on the next working day");
    const auto shifts = records_of<factory::resource_shift>(rig.rec);
    require(shifts.size() == 2 && shifts[0].first == 3 &&
                !shifts[0].second.on_shift && shifts[1].first == 4 &&
                shifts[1].second.on_shift,
            "resource_shift emits on off/on transitions");
    require(series_points(rig.rec, "proc/out", "plate") ==
                points_t{{7, 1}},
            "output appears only at the resumed completion");
  }

  // ---- transport gate + start-of-day snapshot --------------------------
  {
    auto model = make_schematic(
        {make_block("src", 3,
                    {src_part("widget", 10, 1), buf_part("widget", 100, 0)}),
         make_block("dst", 60, {sink_part("widget", 10)})},
        {factory::schematic_connection{.id = "c1",
                                       .from = "src",
                                       .to = "dst",
                                       .delay_ticks = 1}});
    Rig rig(model, 10, 1);
    rig.run_until(10);
    rig.finish();

    // Gate is 3/day. Day 1 emits 3 (gate spent) and sends nothing;
    // sends of 3 happen on days 2,4,6,8,10 and arrivals (delay 1) on
    // days 3,5,7,9. On send days the gate is spent so emission is 0.
    std::vector<std::int64_t> moved_times;
    for (const auto &[time, move] : records_of<factory::job_moved>(rig.rec)) {
      require(move.from.str() == "src/buffer" && move.to.str() == "dst/in",
              "all moves use the src->dst connection buffers");
      moved_times.push_back(time);
    }
    std::vector<std::int64_t> expected_moves;
    for (const std::int64_t day : {2, 4, 6, 8, 10}) {
      for (int i = 0; i < 3; ++i) {
        expected_moves.push_back(day); // send
      }
    }
    for (const std::int64_t day : {3, 5, 7, 9}) {
      for (int i = 0; i < 3; ++i) {
        expected_moves.push_back(day); // arrive
      }
    }
    // Records are in event order, which interleaves sends/arrives by
    // day; compare as sorted multisets by counting per day instead.
    for (const std::int64_t day : {1, 2, 3, 4, 5, 6, 7, 8, 9, 10}) {
      std::int64_t at_day = 0;
      for (const std::int64_t t : moved_times) {
        if (t == day) {
          ++at_day;
        }
      }
      std::int64_t expected_at_day = 0;
      for (const std::int64_t t : expected_moves) {
        if (t == day) {
          ++expected_at_day;
        }
      }
      require(at_day == expected_at_day,
              "transport respects the gate and the start-of-day snapshot");
    }
    require(series_points(rig.rec, "src/buffer", "widget") ==
                points_t{{1, 1}, {1, 2}, {1, 3}, {2, 2}, {2, 1}, {2, 0},
                         {3, 1}, {3, 2}, {3, 3}, {4, 2}, {4, 1}, {4, 0},
                         {5, 1}, {5, 2}, {5, 3}, {6, 2}, {6, 1}, {6, 0},
                         {7, 1}, {7, 2}, {7, 3}, {8, 2}, {8, 1}, {8, 0},
                         {9, 1}, {9, 2}, {9, 3}, {10, 2}, {10, 1}, {10, 0}},
            "gated source buffer series");
    require(rig.world.sink_consumed_total(1) == 12,
            "twelve units arrive at the sink by day 10");
  }

  // ---- overflow goes to pending, never dropped, no stock_out -----------
  {
    auto model = make_schematic({make_block(
        "cell", 60,
        {src_part("widget", 5, 1), buf_part("widget", 2, 0),
         sink_part("widget", 1)})});
    Rig rig(model, 3, 1);
    rig.run_until(3);
    rig.finish();

    require(records_of<factory::job_created>(rig.rec).size() == 15,
            "fifteen units created over three days");
    require(rig.world.buffer_level(buffer_named(rig, "cell/buffer")) == 2,
            "buffer stays at capacity");
    require(rig.world.pending_count(0, item_named(rig, "widget")) == 10,
            "overflow accumulates in pending");
    require(rig.world.sink_consumed_total(0) == 3,
            "sink consumed one unit per day (2 buffer + 3 pending + 10 = 15)");
    require(rig.rec.counts().stockout_events == 0,
            "buffer-full overflow emits no stock_out");
    require(series_points(rig.rec, "cell/buffer", "widget") ==
                points_t{{1, 1}, {1, 2}, {2, 1}, {2, 2}, {3, 1}, {3, 2}},
            "overflow buffer series");
  }

  // ---- pending drains on later days ------------------------------------
  {
    auto model = make_schematic({make_block(
        "cell", 60,
        {src_part("widget", 4, 5), buf_part("widget", 2, 0),
         sink_part("widget", 1)})});
    Rig rig(model, 8, 1);
    rig.run_until(8);
    rig.finish();

    // Day 5 emits 4: buffer 2, sink 1, pending 1. The pending unit
    // retries into the buffer on day 7 and is sunk on day 8.
    require(rig.world.pending_total(0) == 0, "pending drains by day 8");
    require(rig.world.buffer_level(buffer_named(rig, "cell/buffer")) == 0,
            "buffer empty after draining");
    require(rig.world.sink_consumed_total(0) == 4,
            "all four emitted units were sunk");
    require(series_points(rig.rec, "cell/buffer", "widget") ==
                points_t{{5, 1}, {5, 2}, {6, 1}, {7, 2}, {7, 1}, {8, 0}},
            "pending drain buffer series");
    require(rig.rec.counts().stockout_events == 0,
            "pending drain emits no stock_out");
  }

  // ---- sink quota, FIFO orders, completion timing and late flag --------
  {
    auto model = make_schematic({make_block(
        "dest", 60, {buf_part("plate", 10, 6), sink_part("plate", 2)})});
    Rig rig(model, 4, 1);
    const item_index plate = item_named(rig, "plate");
    // Seeded out of order on purpose: FIFO is (releaseDay, order id).
    rig.world.add_order(factory::order_id{"order-2"}, plate, 2, 0, 3);
    rig.world.add_order(factory::order_id{"order-1"}, plate, 3, 0, 1);
    rig.world.add_order(factory::order_id{"order-3"}, plate, 2, 2, 10);
    rig.run_until(4);
    rig.finish();

    const auto released = records_of<factory::order_released>(rig.rec);
    require(released.size() == 3 && released[0].first == 0 &&
                released[0].second.order.str() == "order-1" &&
                released[1].first == 0 &&
                released[1].second.order.str() == "order-2" &&
                released[2].first == 2 &&
                released[2].second.order.str() == "order-3",
            "orders release at init (day 0) and on their release day, FIFO");
    // order-1 (3 units, due day 1): filled days 1-2, completed day 2,
    // late. order-2 (2 units, due day 3): completed day 3, not late.
    // order-3 (released day 2): one unit filled day 3, then the buffer
    // is empty.
    const auto completed = records_of<factory::order_completed>(rig.rec);
    require(completed.size() == 2 && completed[0].first == 2 &&
                completed[0].second.order.str() == "order-1" &&
                completed[0].second.quantity == 3 &&
                completed[0].second.late &&
                completed[1].first == 3 &&
                completed[1].second.order.str() == "order-2" &&
                completed[1].second.quantity == 2 &&
                !completed[1].second.late,
            "order_completed fires only at zero remaining, with late flags");
    const auto outs = records_of<factory::stock_out>(rig.rec);
    require(outs.size() == 1 && outs[0].first == 4 &&
                outs[0].second.shortfall == 1 &&
                outs[0].second.buffer.str() == "dest/buffer",
            "sink stock_out only when open-order demand exceeds stock");
    require(series_points(rig.rec, "dest/buffer", "plate") ==
                points_t{{1, 5}, {1, 4}, {2, 3}, {2, 2}, {3, 1}, {3, 0}},
            "sink pull drains two units per day");
    for (const engine::runtime_order &order : rig.world.orders) {
      if (order.id.str() == "order-3") {
        require(order.remaining == 1, "order-3 still has one unit open");
      }
    }
    require(rig.world.sink_consumed_total(0) == 6,
            "sink consumed the six initial units");
  }

  // ---- disabled blocks produce no kernel block --------------------------
  {
    auto model = make_schematic(
        {make_block("src", 60,
                    {src_part("ore", 1, 1), buf_part("ore", 10, 0)}),
         make_block("mid", 60, {proc_part("ore", "plate", 1, 0.0)}, false),
         make_block("dst", 60, {sink_part("plate", 1)})},
        {factory::schematic_connection{.id = "c1",
                                       .from = "src",
                                       .to = "mid",
                                       .delay_ticks = 1},
         factory::schematic_connection{.id = "c2",
                                       .from = "mid",
                                       .to = "dst",
                                       .delay_ticks = 1}});
    Rig rig(model, 2, 1);
    require(rig.kernel.block_count() == 2,
            "disabled block produces no kernel block");
    require(rig.world.spec->blocks.size() == 2,
            "disabled block produces no world entry");
    rig.run_until(2);
    rig.finish();
    require(records_of<factory::job_created>(rig.rec).size() == 2,
            "enabled source still runs");
  }

  (void)scrap_good;
  std::cout << "blocks_test ok\n";
}
