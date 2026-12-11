#include <api/serialize.hpp>
#include <api/simulator.hpp>
#include <engine/compile.hpp>

#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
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

schematic_block_config::source_part src_part(std::string item,
                                             std::int64_t qty,
                                             std::int64_t interval) {
  return {.item = std::move(item),
          .quantity_per_cycle = qty,
          .interval_ticks = interval};
}
schematic_block_config::processor_part
proc_part(std::string in, std::string out, std::int64_t ticks, double scrap) {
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
    std::vector<schematic_block_config::part> parts) {
  factory::schematic_block block;
  block.id = id;
  block.name = id;
  block.config.capacity_per_minute = capacity;
  block.config.enabled = true;
  block.config.parts = std::move(parts);
  return block;
}

factory::schematic
make_schematic(std::vector<factory::schematic_block> blocks) {
  factory::schematic model;
  model.blocks = std::move(blocks);
  return model;
}

engine::compiled_schematic compile_or_die(const factory::schematic &model,
                                          std::int64_t horizon,
                                          std::int64_t warmup,
                                          std::uint64_t seed) {
  const auto result =
      engine::compile_schematic(model, engine::compile_options{
                                           .horizon_days = horizon,
                                           .warmup_days = warmup,
                                           .seed = seed});
  require(result.value.has_value(), "test schematic compiles");
  return *result.value;
}

// Same shape as blocks_test's first case: one block holding a source,
// a buffer, and a sink for "widget".
factory::schematic cell_schematic() {
  return make_schematic({make_block(
      "cell", 60,
      {src_part("widget", 2, 3), buf_part("widget", 10, 0),
       sink_part("widget", 1)})});
}

std::int64_t snapshot_buffer_level(const factory::snapshot &snap,
                                   std::string_view buffer) {
  for (const factory::buffer_state &state : snap.buffers) {
    if (state.buffer.str() == buffer) {
      return state.quantity;
    }
  }
  require(false, "snapshot buffer exists");
  return -1;
}

bool snapshot_equal(const factory::snapshot &a, const factory::snapshot &b) {
  if (a.time != b.time || a.last_seq != b.last_seq ||
      a.buffers.size() != b.buffers.size() ||
      a.resources.size() != b.resources.size() || a.jobs.size() != b.jobs.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.buffers.size(); ++i) {
    if (!(a.buffers[i].buffer == b.buffers[i].buffer) ||
        !(a.buffers[i].item == b.buffers[i].item) ||
        a.buffers[i].quantity != b.buffers[i].quantity) {
      return false;
    }
  }
  for (std::size_t i = 0; i < a.resources.size(); ++i) {
    if (!(a.resources[i].resource == b.resources[i].resource) ||
        a.resources[i].status != b.resources[i].status ||
        a.resources[i].current_job.has_value() !=
            b.resources[i].current_job.has_value() ||
        (a.resources[i].current_job.has_value() &&
         !(*a.resources[i].current_job == *b.resources[i].current_job))) {
      return false;
    }
  }
  for (std::size_t i = 0; i < a.jobs.size(); ++i) {
    if (!(a.jobs[i].job == b.jobs[i].job) ||
        !(a.jobs[i].order == b.jobs[i].order) ||
        !(a.jobs[i].next_step == b.jobs[i].next_step) ||
        !(a.jobs[i].location == b.jobs[i].location) ||
        a.jobs[i].quantity != b.jobs[i].quantity) {
      return false;
    }
  }
  return true;
}

bool kpis_equal(const factory::kpi_report &a, const factory::kpi_report &b) {
  if (a.window_start != b.window_start || a.window_end != b.window_end ||
      a.mean_wip != b.mean_wip || a.orders_completed != b.orders_completed ||
      a.orders_late != b.orders_late ||
      a.stockout_events != b.stockout_events ||
      a.products.size() != b.products.size() ||
      a.resources.size() != b.resources.size() ||
      a.buffers.size() != b.buffers.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.products.size(); ++i) {
    if (!(a.products[i].product == b.products[i].product) ||
        a.products[i].completed != b.products[i].completed ||
        a.products[i].throughput_per_tick != b.products[i].throughput_per_tick ||
        a.products[i].mean_cycle_time != b.products[i].mean_cycle_time ||
        a.products[i].p95_cycle_time != b.products[i].p95_cycle_time) {
      return false;
    }
  }
  for (std::size_t i = 0; i < a.resources.size(); ++i) {
    if (!(a.resources[i].resource == b.resources[i].resource) ||
        a.resources[i].utilization != b.resources[i].utilization ||
        a.resources[i].downtime_fraction != b.resources[i].downtime_fraction ||
        a.resources[i].jobs_processed != b.resources[i].jobs_processed) {
      return false;
    }
  }
  for (std::size_t i = 0; i < a.buffers.size(); ++i) {
    if (!(a.buffers[i].buffer == b.buffers[i].buffer) ||
        a.buffers[i].mean_level != b.buffers[i].mean_level ||
        a.buffers[i].max_level != b.buffers[i].max_level ||
        a.buffers[i].mean_wait != b.buffers[i].mean_wait) {
      return false;
    }
  }
  return true;
}

bool reports_equal(const factory::run_report &a,
                   const factory::run_report &b) {
  if (a.meta.schema_version != b.meta.schema_version ||
      a.meta.seed != b.meta.seed || a.meta.end_time != b.meta.end_time ||
      a.meta.events_processed != b.meta.events_processed ||
      a.meta.status != b.meta.status ||
      factory::to_ndjson(a.log) != factory::to_ndjson(b.log) ||
      a.snapshots.size() != b.snapshots.size()) {
    return false;
  }
  for (std::size_t i = 0; i < a.snapshots.size(); ++i) {
    if (!snapshot_equal(a.snapshots[i], b.snapshots[i])) {
      return false;
    }
  }
  return kpis_equal(a.kpis, b.kpis);
}

template <typename T>
std::vector<std::pair<std::int64_t, T>>
records_of(const std::vector<factory::log_record> &log) {
  std::vector<std::pair<std::int64_t, T>> out;
  for (const factory::log_record &record : log) {
    if (const auto *value = std::get_if<T>(&record.paylod)) {
      out.emplace_back(static_cast<std::int64_t>(record.time), *value);
    }
  }
  return out;
}

class collecting_sink final : public factory::event_sink {
public:
  void on_record(const factory::log_record &record) override {
    records.push_back(record);
  }
  std::vector<factory::log_record> records;
};

// Hand-built factory_def used for validate() and the factory-path
// replication tests: one step b-in -> b-out on resource r1.
factory::factory_def make_hand_factory() {
  factory::factory_def def;
  def.schema_version = "1.0";
  def.name = "hand";
  def.items.push_back(factory::item_def{
      .id = factory::item_id{"widget"},
      .name = "widget",
      .unit = "",
      .is_raw_material = false,
      .is_finished_good = true,
  });
  def.buffers.push_back(factory::buffer_def{
      .id = factory::buffer_id{"b-in"},
      .name = "b-in",
      .restricted_to = factory::item_id{"widget"},
      .capacity = 10,
  });
  def.buffers.push_back(factory::buffer_def{
      .id = factory::buffer_id{"b-out"},
      .name = "b-out",
      .restricted_to = factory::item_id{"widget"},
      .capacity = 10,
  });
  def.resources.push_back(factory::resource_def{
      .id = factory::resource_id{"r1"},
      .name = "r1",
      .kind = factory::resource_kind::machine,
      .units = 1,
  });
  factory::step_def step;
  step.id = factory::step_id{"s1"};
  step.name = "s1";
  step.eligible_resources = {factory::resource_id{"r1"}};
  step.process_time = factory::constant{1.0};
  step.input_buffer = factory::buffer_id{"b-in"};
  step.output_buffer = factory::buffer_id{"b-out"};
  step.consumes = {factory::bom_line{factory::item_id{"widget"}, 1}};
  step.produces = {factory::bom_line{factory::item_id{"widget"}, 1}};
  step.yield = 1.0;
  def.routings.push_back(factory::routing_def{
      .id = factory::routing_id{"rt1"},
      .product = factory::item_id{"widget"},
      .steps = {step},
  });
  def.transports.push_back(factory::transport_def{
      .from = factory::buffer_id{"b-in"},
      .to = factory::buffer_id{"b-out"},
      .travel_time = factory::constant{1.0},
  });
  return def;
}

factory::scenario make_hand_scenario(std::uint64_t seed) {
  factory::scenario scen;
  scen.seed = seed;
  scen.horizon = 6;
  scen.warmup = 0;
  scen.time_unit = factory::time::time_unit::day;
  scen.orders.push_back(factory::order_release{
      .id = factory::order_id{"o1"},
      .product = factory::item_id{"widget"},
      .quantity = 2,
      .release_at = 0,
      .due = 50,
  });
  scen.init_state.buffers.push_back(factory::buffer_level{
      .buffer = factory::buffer_id{"b-in"},
      .item = factory::item_id{"widget"},
      .quantity = 3,
  });
  return scen;
}

} // namespace

int main() {
  const factory::run_options daily{
      .snapshot_interval = 1, .keep_log = true, .compute_kpis = true};

  // ---- AE2-scale: source -> buffer -> sink, 30 days ---------------------
  {
    const auto bundle = compile_or_die(cell_schematic(), 30, 0, 7);
    factory::simulation sim(bundle, daily);
    const factory::run_report report = sim.finish();

    require(report.meta.status == factory::run_status::completed,
            "AE2 run completes");
    require(report.meta.seed == 7 && report.meta.end_time == 30,
            "AE2 meta carries bundle seed and horizon");
    require(report.meta.events_processed == report.log.size(),
            "AE2 events_processed counts the kept log");
    require(report.diagnostics.empty(), "AE2 finish has no diagnostics");
    require(report.snapshots.size() == 30, "AE2 daily snapshots over 30 days");
    require(sim.finished() && sim.now() == 30, "AE2 finished at horizon");

    // Hand derivation from U5 pinned semantics (blocks.cpp handle_day
    // order per block per day: transport pulls, processor pull, sink
    // pull, THEN source emission; source emits qty 2 only when
    // day % 3 == 0, subject to the 60/day gate which never binds;
    // emitted units allocate to the accepting buffer; the sink pulls
    // 1/day from the buffer before that day's emission):
    //   day 1: sink 0, emit 0          -> level 0
    //   day 2: sink 0, emit 0          -> level 0
    //   day 3: sink 0, emit 2          -> level 2
    //   day 4: sink 1                  -> level 1
    //   day 5: sink 1                  -> level 0
    //   day 6: sink 0, emit 2          -> level 2
    //   day 7: sink 1                  -> level 1
    //   day 8: sink 1                  -> level 0
    //   day 9: sink 0, emit 2          -> level 2
    //   day 10: sink 1                 -> level 1
    // and the period-3 pattern repeats (day % 3 == 0 -> 2, == 1 -> 1
    // after day 1, == 2 -> 0).
    const std::vector<std::int64_t> first_ten{0, 0, 2, 1, 0, 2, 1, 0, 2, 1};
    for (std::size_t i = 0; i < report.snapshots.size(); ++i) {
      const auto &snap = report.snapshots[i];
      require(snap.time == static_cast<std::int64_t>(i) + 1,
              "AE2 snapshots are taken at each day boundary");
      std::int64_t expected = 0;
      if (snap.time >= 3) {
        expected = snap.time % 3 == 0 ? 2 : (snap.time % 3 == 1 ? 1 : 0);
      }
      require(snapshot_buffer_level(snap, "cell/buffer") == expected,
              "AE2 hand-computed buffer level series");
      if (i < first_ten.size()) {
        require(expected == first_ten[i], "AE2 first-ten derivation matches");
      }
      if (i > 0) {
        require(snap.last_seq >= report.snapshots[i - 1].last_seq,
                "AE2 snapshot seq is non-decreasing");
      }
      for (const factory::job_state &job : snap.jobs) {
        require(job.order.str() == "push-widget",
                "AE2 snapshot jobs carry the push order");
        require(job.next_step.empty(),
                "AE2 snapshot jobs have no routed processor step");
      }
    }

    // finish() is idempotent: the second call returns the cached report.
    const factory::run_report again = sim.finish();
    require(reports_equal(report, again), "finish() second call is cached");
  }

  // ---- snapshot job order/next_step for routed push jobs ------------------
  {
    // Source emits 2 ore/day; the processor (5 days) is busy with the
    // first job while the second arrives and queues, so its snapshot
    // entries carry order "push-ore" and next_step "proc/step".
    auto schematic = make_schematic({
        make_block("src", 60, {src_part("ore", 2, 1)}),
        make_block("proc", 60,
                   {proc_part("ore", "plate", 5, 0.0),
                    buf_part("plate", 10, 0)}),
    });
    schematic.connections.push_back(factory::schematic_connection{
        .id = "c1", .from = "src", .to = "proc", .delay_ticks = 1});
    const auto bundle = compile_or_die(schematic, 6, 0, 1);
    factory::simulation sim(bundle, daily);
    const factory::run_report report = sim.finish();
    bool saw_queued_push_job = false;
    for (const factory::snapshot &snap : report.snapshots) {
      for (const factory::job_state &job : snap.jobs) {
        if (job.job.str() == "job-2") {
          require(job.order.str() == "push-ore",
                  "queued push job snapshot carries push-ore");
          require(job.next_step.str() == "proc/step",
                  "queued push job snapshot carries the routed step");
          saw_queued_push_job = true;
        }
      }
    }
    require(saw_queued_push_job, "queued push job appears in snapshots");
  }

  // ---- snapshot_interval semantics --------------------------------------
  {
    const auto bundle = compile_or_die(cell_schematic(), 30, 0, 7);
    factory::simulation finish_only(
        bundle, factory::run_options{.snapshot_interval = 0});
    const factory::run_report report = finish_only.finish();
    require(report.snapshots.size() == 1,
            "interval 0 snapshots only on finish");
    require(report.snapshots.front().time == 30,
            "interval 0 final snapshot is at the horizon");
    require(snapshot_buffer_level(report.snapshots.front(), "cell/buffer") == 2,
            "interval 0 final level matches day-30 derivation");

    factory::simulation every_two(
        bundle, factory::run_options{.snapshot_interval = 2});
    const factory::run_report two = every_two.finish();
    require(two.snapshots.size() == 15 && two.snapshots.back().time == 30,
            "interval 2 snapshots every second day");
  }

  // ---- determinism (same bundle + seed twice) ---------------------------
  {
    const auto bundle = compile_or_die(cell_schematic(), 30, 0, 11);
    factory::simulation first(bundle, daily);
    factory::simulation second(bundle, daily);
    const factory::run_report a = first.finish();
    const factory::run_report b = second.finish();
    require(factory::to_ndjson(a.log) == factory::to_ndjson(b.log),
            "deterministic NDJSON logs are byte-identical");
    require(!a.snapshots.empty() &&
                snapshot_equal(a.snapshots.back(), b.snapshots.back()),
            "deterministic final snapshots are identical");
    require(reports_equal(a, b), "deterministic reports are identical");

    const auto recompiled = compile_or_die(cell_schematic(), 30, 0, 11);
    factory::simulation third(recompiled, daily);
    require(factory::to_ndjson(third.finish().log) == factory::to_ndjson(a.log),
            "recompiled bundle runs deterministically identically");
  }

  // ---- warmup KPIs --------------------------------------------------------
  {
    // Buffer holds 20 plate; sink pulls 2/day. Orders o1..o4 (qty
    // 4,4,4,8, all released day 0) complete on days 2, 4, 6, 10 in
    // FIFO order, so with warmup=10 exactly one completion (day 10,
    // inclusive window end) counts.
    const auto schematic = make_schematic({make_block(
        "dest", 60, {buf_part("plate", 30, 20), sink_part("plate", 2)})});
    auto bundle = compile_or_die(schematic, 30, 10, 1);
    for (const auto &[id, qty] : std::vector<std::pair<std::string, std::int64_t>>{
             {"o1", 4}, {"o2", 4}, {"o3", 4}, {"o4", 8}}) {
      bundle.scenario.orders.push_back(factory::order_release{
          .id = factory::order_id{id},
          .product = factory::item_id{"plate"},
          .quantity = qty,
          .release_at = 0,
          .due = 100,
      });
    }
    factory::simulation sim(bundle, daily);
    const factory::run_report report = sim.finish();

    std::int64_t manual_after_warmup = 0;
    for (const auto &[time, done] :
         records_of<factory::order_completed>(report.log)) {
      (void)done;
      if (time >= 10) {
        ++manual_after_warmup;
      }
    }
    require(records_of<factory::order_completed>(report.log).size() == 4,
            "warmup fixture completes four orders in total");
    require(manual_after_warmup == 1, "warmup fixture manual count is one");
    require(report.kpis.orders_completed == manual_after_warmup,
            "warmup KPI orders_completed equals manual day>=10 count");
    require(report.kpis.window_start == 10 && report.kpis.window_end == 30,
            "KPI window is [warmup, horizon]");

    const factory::kpi_report standalone = factory::compute_kpis(
        bundle.factory, report.log, 10, 30);
    require(standalone.orders_completed == manual_after_warmup,
            "standalone compute_kpis matches the online path");

    // keep_log=false: identical KPIs from recorder accumulators, empty log.
    factory::simulation silent(
        bundle, factory::run_options{.snapshot_interval = 1,
                                     .keep_log = false});
    const factory::run_report silent_report = silent.finish();
    require(silent_report.log.empty(), "keep_log=false retains no log");
    require(silent_report.kpis.orders_completed == manual_after_warmup,
            "keep_log=false KPIs still match the manual count");
  }

  // ---- validate() ---------------------------------------------------------
  {
    const auto bundle = compile_or_die(cell_schematic(), 10, 0, 1);
    require(factory::validate(bundle.factory).empty(),
            "clean compiled factory validates empty");
    require(factory::validate(bundle.factory, bundle.scenario).empty(),
            "clean compiled factory+scenario validates empty");
    require(!factory::has_errors(factory::validate(bundle.factory)),
            "clean factory has no errors");

    const factory::factory_def clean = make_hand_factory();
    const factory::scenario good_scen = make_hand_scenario(1);
    require(factory::validate(clean).empty(), "clean hand factory validates");
    require(factory::validate(clean, good_scen).empty(),
            "clean hand factory+scenario validates");

    const auto has_error = [](const factory::factory_def &def,
                              const factory::scenario &scen) {
      return factory::has_errors(factory::validate(def, scen));
    };

    factory::factory_def mutated = clean;
    mutated.routings[0].steps[0].input_buffer = factory::buffer_id{"missing"};
    require(has_error(mutated, good_scen), "missing step input buffer errors");

    mutated = clean;
    mutated.routings[0].steps[0].output_buffer = factory::buffer_id{"missing"};
    require(has_error(mutated, good_scen), "missing step output buffer errors");

    mutated = clean;
    mutated.transports[0].from = factory::buffer_id{"missing"};
    require(has_error(mutated, good_scen), "missing transport endpoint errors");

    mutated = clean;
    mutated.routings[0].steps[0].yield = 1.5;
    require(has_error(mutated, good_scen), "yield above 1 errors");

    mutated = clean;
    mutated.routings[0].steps[0].yield = -0.1;
    require(has_error(mutated, good_scen), "negative yield errors");

    mutated = clean;
    mutated.resources[0].units = 0;
    require(has_error(mutated, good_scen), "zero resource units errors");

    mutated = clean;
    mutated.buffers[0].capacity = -1;
    require(has_error(mutated, good_scen), "negative buffer capacity errors");

    factory::scenario bad_scen = good_scen;
    bad_scen.horizon = 0;
    bad_scen.warmup = 0;
    require(has_error(clean, bad_scen), "zero horizon scenario errors");

    bad_scen = good_scen;
    bad_scen.warmup = bad_scen.horizon;
    require(has_error(clean, bad_scen), "warmup == horizon errors");

    // run() surfaces validation failures as invalid_input reports.
    mutated = clean;
    mutated.routings[0].steps[0].input_buffer = factory::buffer_id{"missing"};
    const factory::run_report invalid =
        factory::run(mutated, good_scen, daily);
    require(invalid.meta.status == factory::run_status::invalid_input &&
                factory::has_errors(invalid.diagnostics) && invalid.log.empty(),
            "run() reports invalid input without running");
  }

  // ---- step() and run_until()/finish() equivalence ------------------------
  {
    const auto bundle = compile_or_die(cell_schematic(), 30, 0, 5);
    factory::simulation stepped(bundle, daily);
    require(stepped.step(), "step dispatches a kernel event");
    std::int64_t previous_time = stepped.now();
    std::uint64_t previous_seq = stepped.snap().last_seq;
    require(previous_time >= 0, "step advances time monotonically (start)");
    for (int i = 0; i < 3; ++i) {
      require(stepped.step(), "step keeps dispatching");
      const std::int64_t now = stepped.now();
      const std::uint64_t seq = stepped.snap().last_seq;
      require(now >= previous_time, "step time is non-decreasing");
      require(seq >= previous_seq, "step seq is non-decreasing");
      previous_time = now;
      previous_seq = seq;
    }

    factory::simulation partial(bundle, daily);
    partial.run_until(15);
    require(partial.now() == 15, "run_until(mid) lands on the day boundary");
    const factory::run_report partial_report = partial.finish();

    factory::simulation full(bundle, daily);
    const factory::run_report full_report = full.finish();
    require(partial_report.snapshots.size() == full_report.snapshots.size(),
            "run_until(mid)+finish snapshot count equals full run()");
    require(reports_equal(partial_report, full_report),
            "run_until(mid)+finish equals full run() report");
  }

  // ---- inject(release_order) ----------------------------------------------
  {
    const auto schematic = make_schematic({make_block(
        "cell", 60, {buf_part("widget", 10, 10), sink_part("widget", 1)})});
    const auto bundle = compile_or_die(schematic, 10, 0, 3);
    collecting_sink collector;
    factory::simulation sim(
        bundle, factory::run_options{.snapshot_interval = 1,
                                     .keep_log = true,
                                     .compute_kpis = true,
                                     .sink = &collector});
    sim.run_until(3);
    require(sim.now() == 3, "inject fixture reaches day 3");
    const std::size_t before = collector.records.size();

    sim.inject(factory::release_order{factory::order_release{
        .id = factory::order_id{"o-inj"},
        .product = factory::item_id{"widget"},
        .quantity = 2,
        .release_at = 3,
    }});
    require(collector.records.size() == before + 1,
            "inject release_order emits immediately");
    const factory::log_record &emitted = collector.records.back();
    const auto *released =
        std::get_if<factory::order_released>(&emitted.paylod);
    require(released != nullptr && released->order.str() == "o-inj" &&
                released->quantity == 2 && emitted.time == 3,
            "injected order_released carries id, quantity, and now()");

    sim.run_to_end();
    const factory::run_report report = sim.finish();
    bool completed = false;
    for (const auto &[time, done] :
         records_of<factory::order_completed>(report.log)) {
      (void)time;
      completed = completed || done.order.str() == "o-inj";
    }
    require(completed, "sink completes the injected order");
    require(report.kpis.orders_completed == 1,
            "injected completion is counted in KPIs");
  }

  // ---- inject(cancel_order) -------------------------------------------------
  {
    const auto schematic = make_schematic({make_block(
        "cell", 60, {buf_part("widget", 10, 10), sink_part("widget", 1)})});
    const auto bundle = compile_or_die(schematic, 10, 0, 3);
    factory::simulation sim(bundle, daily);
    sim.run_until(2);
    sim.inject(factory::release_order{factory::order_release{
        .id = factory::order_id{"o-flow"},
        .product = factory::item_id{"widget"},
        .quantity = 2,
        .release_at = 2,
    }});
    sim.inject(factory::cancel_order{factory::order_id{"o-flow"}});
    sim.run_to_end();
    const factory::run_report report = sim.finish();
    const auto cancelled =
        records_of<factory::order_cancelled>(report.log);
    require(cancelled.size() == 1 && cancelled[0].first == 2 &&
                cancelled[0].second.order.str() == "o-flow",
            "inject cancel_order cancels an open order immediately");
    require(records_of<factory::order_completed>(report.log).empty(),
            "cancelled order never completes");
    require(report.kpis.orders_completed == 0,
            "cancelled order is not counted as completed");
  }

  // ---- inject queued commands apply at the next day start -------------------
  {
    // Processor takes 5 days; the job starts day 1 and would finish
    // day 6. Going off-shift at day 2 suspends it with 4 days left;
    // resuming day 4 finishes it day 8.
    const auto schematic = make_schematic({make_block(
        "proc", 60,
        {proc_part("ore", "plate", 5, 0.0), buf_part("ore", 10, 1)})});
    const auto bundle = compile_or_die(schematic, 10, 0, 1);

    factory::simulation online_sim(bundle, daily);
    online_sim.run_until(1);
    online_sim.inject(factory::set_resource_online{
        .source = factory::resource_id{"proc/resource"}, .online = false});
    online_sim.run_until(3);
    online_sim.inject(factory::set_resource_online{
        .source = factory::resource_id{"proc/resource"}, .online = true});
    online_sim.run_to_end();
    const factory::run_report online_report = online_sim.finish();
    const auto shifts =
        records_of<factory::resource_shift>(online_report.log);
    require(shifts.size() >= 2 && shifts[0].first == 2 &&
                !shifts[0].second.on_shift && shifts[1].first == 4 &&
                shifts[1].second.on_shift,
            "queued set_resource_online applies at the next day start");
    const auto finished_steps =
        records_of<factory::step_finished>(online_report.log);
    require(finished_steps.size() == 1 && finished_steps[0].first == 8,
            "off-shift suspension delays completion to day 8");

    factory::simulation broken_sim(bundle, daily);
    broken_sim.run_until(1);
    broken_sim.inject(factory::force_breakdown{
        .resource = factory::resource_id{"proc/resource"}, .repair_time = 2});
    broken_sim.run_to_end();
    const factory::run_report broken_report = broken_sim.finish();
    const auto failed =
        records_of<factory::resource_failed>(broken_report.log);
    const auto repaired =
        records_of<factory::resource_repaired>(broken_report.log);
    require(failed.size() == 1 && failed[0].first == 2,
            "queued force_breakdown fails the resource at day start");
    require(repaired.size() == 1 && repaired[0].first == 4,
            "breakdown repairs after repair_time days");
    const auto broken_finished =
        records_of<factory::step_finished>(broken_report.log);
    require(broken_finished.size() == 1 && broken_finished[0].first == 8,
            "breakdown suspension delays completion to day 8");
  }

  // ---- U8: run_summary values equal compute_kpis ground truth -------------
  {
    auto schematic = make_schematic({
        make_block("src", 60, {src_part("ore", 2, 1)}),
        make_block("proc", 60,
                   {proc_part("ore", "plate", 2, 0.0),
                    buf_part("plate", 20, 0)}),
        make_block("dest", 60, {sink_part("plate", 10)}),
    });
    schematic.connections.push_back(factory::schematic_connection{
        .id = "c1", .from = "src", .to = "proc", .delay_ticks = 1});
    schematic.connections.push_back(factory::schematic_connection{
        .id = "c2", .from = "proc", .to = "dest", .delay_ticks = 1});
    auto bundle = compile_or_die(schematic, 20, 2, 1);
    bundle.scenario.orders.push_back(factory::order_release{
        .id = factory::order_id{"o1"},
        .product = factory::item_id{"plate"},
        .quantity = 2,
        .release_at = 0,
        .due = 1,
    });
    bundle.scenario.orders.push_back(factory::order_release{
        .id = factory::order_id{"o2"},
        .product = factory::item_id{"plate"},
        .quantity = 4,
        .release_at = 0,
        .due = 9,
    });
    bundle.scenario.scheduled_commands.push_back(factory::scheduled_command{
        .at = 3,
        .cmd = factory::force_breakdown{
            .resource = factory::resource_id{"proc/resource"},
            .repair_time = 2}});

    factory::simulation sim(bundle, daily);
    const factory::run_report report = sim.finish();
    require(report.meta.status == factory::run_status::completed,
            "U8 KPI fixture run completes");
    require(report.meta.library_version == "1.0.0",
            "U8 fixture finish() stamps library_version");

    const factory::kpi_report ground =
        factory::compute_kpis(bundle.factory, report.log, 2, 20);
    require(kpis_equal(report.kpis, ground),
            "online KPIs equal compute_kpis(model, log, warmup, horizon)");

    const factory::resource_kpi *proc_resource = nullptr;
    for (const factory::resource_kpi &resource : ground.resources) {
      if (resource.resource.str() == "proc/resource")
        proc_resource = &resource;
    }
    const factory::buffer_kpi *proc_buffer = nullptr;
    for (const factory::buffer_kpi &buffer : ground.buffers) {
      if (buffer.buffer.str() == "proc/buffer")
        proc_buffer = &buffer;
    }
    require(proc_resource != nullptr && proc_buffer != nullptr,
            "U8 fixture has proc resource and buffer KPIs");
    require(proc_resource->utilization > 0.0 &&
                proc_resource->downtime_fraction > 0.0,
            "U8 fixture resource is busy with real downtime");
    require(proc_buffer->max_level > 0,
            "U8 fixture buffer accumulates stock");
    require(ground.orders_completed > 0,
            "U8 fixture completes at least one order");

    const auto fmt = [](double value) {
      std::ostringstream stream;
      stream << value;
      return stream.str();
    };
    const std::string summary = factory::to_run_summary_ndjson(report, 77);
    const std::vector<std::string> expected_fragments{
        "\"ordersCompleted\":" + std::to_string(ground.orders_completed),
        "\"ordersLate\":" + std::to_string(ground.orders_late),
        "\"stockoutEvents\":" + std::to_string(ground.stockout_events),
        "\"meanWip\":" + fmt(ground.mean_wip),
        "\"resource\":\"proc/resource\",\"utilization\":" +
            fmt(proc_resource->utilization) +
            ",\"downtimeFraction\":" + fmt(proc_resource->downtime_fraction) +
            ",\"jobsProcessed\":" + std::to_string(proc_resource->jobs_processed),
        "\"buffer\":\"proc/buffer\",\"meanLevel\":" +
            fmt(proc_buffer->mean_level) +
            ",\"maxLevel\":" + std::to_string(proc_buffer->max_level),
        "\"windowStart\":2,\"windowEnd\":20",
        "\"seed\":1,\"horizonDays\":20,\"warmupDays\":2",
        "\"libraryVersion\":\"1.0.0\"",
    };
    for (const std::string &fragment : expected_fragments) {
      require(summary.find(fragment) != std::string::npos,
              "run_summary carries the ground-truth value: " + fragment);
    }

    // The CLI configuration (keep_log=false, compute_kpis=true, no
    // retained log) must produce the same summary values from the
    // recorder accumulators -- this catches a compute_kpis flip omission.
    factory::simulation silent(
        bundle, factory::run_options{.snapshot_interval = 0,
                                      .keep_log = false,
                                      .compute_kpis = true});
    const factory::run_report silent_report = silent.finish();
    require(silent_report.log.empty(), "U8 silent run retains no log");
    require(kpis_equal(silent_report.kpis, ground),
            "keep_log=false KPIs equal ground truth");
    const std::string silent_summary =
        factory::to_run_summary_ndjson(silent_report, 78);
    require(silent_summary.find("\"ordersCompleted\":" +
                                std::to_string(ground.orders_completed)) !=
                std::string::npos &&
                silent_summary.find("\"products\":[{\"product\":") !=
                    std::string::npos,
            "keep_log=false run_summary carries non-empty ground-truth KPIs");
  }

  // ---- run_replications() + factory path ------------------------------------
  {
    const factory::factory_def def = make_hand_factory();
    const factory::scenario scen = make_hand_scenario(100);

    const factory::run_report single = factory::run(def, scen);
    require(single.meta.status == factory::run_status::completed,
            "hand factory single run completes");
    require(single.meta.seed == 100, "single run seed is propagated");
    require(!single.log.empty(), "factory path produces a log");
    bool started = false;
    for (const factory::log_record &record : single.log) {
      started = started ||
                std::holds_alternative<factory::step_started>(record.paylod);
    }
    require(started, "factory path runs routing steps from init stock");
    require(single.snapshots.size() == 6,
            "free run() defaults to daily snapshots");

    factory::replication_options opts;
    opts.replications = 3;
    opts.base_seed = 100;
    opts.threads = 4; // documented as ignored (sequential contract)
    const std::vector<factory::run_report> results =
        factory::run_replications(def, scen, opts);
    require(results.size() == 3, "run_replications returns three reports");
    for (std::size_t i = 0; i < results.size(); ++i) {
      require(results[i].meta.seed == 100 + i,
              "replication seeds are base..base+2");
      require(results[i].meta.status == factory::run_status::completed,
              "replications complete");
    }
    require(reports_equal(results[0], single),
            "replication 0 equals single run with seed=base");
  }

  std::cout << "simulator_test ok\n";
}
