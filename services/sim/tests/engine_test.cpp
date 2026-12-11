#include <engine/recorder.hpp>
#include <engine/rng.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <string_view>
#include <vector>

namespace {

void require(bool condition, std::string_view message) {
  if (!condition) {
    std::cerr << "test failed: " << message << '\n';
    std::exit(EXIT_FAILURE);
  }
}

using factory::engine::rng;
using factory::engine::stream_kind;

constexpr int k_draws = 10'000;

std::vector<std::uint64_t> draw_sequence(rng stream, int draws) {
  std::vector<std::uint64_t> out;
  out.reserve(static_cast<std::size_t>(draws));
  for (int i = 0; i < draws; ++i) {
    out.push_back(stream.next_u64());
  }
  return out;
}

// Downstream sink that remembers every record it receives, in order.
class collecting_sink final : public factory::event_sink {
public:
  void on_record(const factory::log_record &record) override {
    records.push_back(record);
  }

  std::vector<factory::log_record> records;
};

} // namespace

int main() {
  // ---- rng streams ----------------------------------------------------

  const std::vector<std::uint64_t> first =
      draw_sequence(rng::for_stream(42, 3, stream_kind::process_time),
                    k_draws);
  const std::vector<std::uint64_t> second =
      draw_sequence(rng::for_stream(42, 3, stream_kind::process_time),
                    k_draws);
  require(first == second,
          "identically seeded streams produce identical sequences");

  const std::vector<std::uint64_t> other_block =
      draw_sequence(rng::for_stream(42, 4, stream_kind::process_time),
                    k_draws);
  require(first != other_block,
          "different block indices produce independent sequences");

  const std::vector<std::uint64_t> other_kind =
      draw_sequence(rng::for_stream(42, 3, stream_kind::time_to_failure),
                    k_draws);
  require(first != other_kind,
          "different stream kinds produce independent sequences");

  const std::vector<std::uint64_t> other_seed =
      draw_sequence(rng::for_stream(43, 3, stream_kind::process_time),
                    k_draws);
  require(first != other_seed,
          "different scenario seeds produce independent sequences");

  require(rng::seed_for_stream(42, 3, 0) ==
              rng::seed_for_stream(42, 3, 0),
          "seed derivation is reproducible");
  require(rng::seed_for_stream(42, 3, 0) !=
              rng::seed_for_stream(42, 4, 0) &&
              rng::seed_for_stream(42, 3, 0) !=
                  rng::seed_for_stream(42, 3, 1),
          "seed derivation separates block index and kind");

  {
    rng doubles = rng::for_stream(7, 0, stream_kind::generic);
    for (int i = 0; i < k_draws; ++i) {
      const double x = doubles.next_double();
      require(x >= 0.0 && x < 1.0, "next_double lands in [0, 1)");
    }
  }

  // ---- distribution sampling ------------------------------------------

  {
    rng stream = rng::for_stream(1, 0, stream_kind::generic);
    require(stream.sample(factory::distribution{factory::constant{2.5}}) ==
                2.5,
            "constant returns its value");
  }

  // Pinned duration rule: max(1, ceil(x)), independent of the stream.
  require(rng::duration_from_sample(0.0) == 1,
          "zero sample converts to the minimum 1-day duration");
  require(rng::duration_from_sample(-3.2) == 1,
          "negative sample converts to the minimum 1-day duration");
  require(rng::duration_from_sample(1.0) == 1,
          "sample of exactly 1 converts to 1");
  require(rng::duration_from_sample(1.2) == 2,
          "sample converts by ceiling");
  require(rng::duration_from_sample(2.0) == 2,
          "integral sample converts to itself");

  {
    rng stream = rng::for_stream(1, 0, stream_kind::generic);
    require(stream.sample_duration_days(
                factory::distribution{factory::constant{0.0}}) == 1,
            "constant zero duration is clamped to 1 day");
    rng stream2 = rng::for_stream(1, 0, stream_kind::generic);
    require(stream2.sample_duration_days(
                factory::distribution{factory::constant{2.3}}) == 3,
            "constant duration converts by ceiling");
    rng stream3 = rng::for_stream(1, 0, stream_kind::generic);
    require(stream3.sample_duration_days(
                factory::distribution{factory::constant{-5.0}}) == 1,
            "negative constant duration is clamped to 1 day");
  }

  {
    rng stream = rng::for_stream(9, 0, stream_kind::generic);
    const factory::distribution dist{factory::uniform{2.0, 5.0}};
    double lo_seen = 5.0;
    double hi_seen = 2.0;
    for (int i = 0; i < k_draws; ++i) {
      const double x = stream.sample(dist);
      require(x >= 2.0 && x < 5.0, "uniform samples land in [lo, hi)");
      lo_seen = std::min(lo_seen, x);
      hi_seen = std::max(hi_seen, x);
    }
    require(hi_seen - lo_seen > 2.5,
            "uniform samples span the range");
  }

  {
    rng stream = rng::for_stream(9, 1, stream_kind::generic);
    const factory::distribution dist{factory::exponential{3.0}};
    double total = 0.0;
    for (int i = 0; i < k_draws; ++i) {
      const double x = stream.sample(dist);
      require(x >= 0.0 && std::isfinite(x),
              "exponential samples are finite and non-negative");
      total += x;
    }
    const double mean = total / static_cast<double>(k_draws);
    require(mean > 2.0 && mean < 4.5,
            "exponential sample mean is near the distribution mean");
  }

  {
    rng stream = rng::for_stream(9, 2, stream_kind::generic);
    double total = 0.0;
    for (int i = 0; i < k_draws; ++i) {
      const auto days = stream.sample_duration_days(
          factory::distribution{factory::exponential{0.5}});
      require(days >= 1, "exponential durations are at least 1 day");
      total += static_cast<double>(days);
    }
    require(total >= static_cast<double>(k_draws),
            "exponential durations accumulate at least 1 per draw");
    rng small = rng::for_stream(11, 2, stream_kind::generic);
    const auto first_day = small.sample_duration_days(
        factory::distribution{factory::exponential{0.01}});
    require(first_day == 1,
            "tiny exponential sample still converts to 1 day");
  }

  {
    rng stream = rng::for_stream(5, 0, stream_kind::generic);
    const factory::distribution dist{factory::normal{-10.0, 1.0, 2.5}};
    for (int i = 0; i < k_draws; ++i) {
      require(stream.sample(dist) >= 2.5,
              "normal samples respect the min clamp");
    }
    rng centered = rng::for_stream(5, 1, stream_kind::generic);
    const factory::distribution centered_dist{
        factory::normal{10.0, 2.0, 0.0}};
    double total = 0.0;
    for (int i = 0; i < k_draws; ++i) {
      total += centered.sample(centered_dist);
    }
    const double mean = total / static_cast<double>(k_draws);
    require(mean > 8.5 && mean < 11.5,
            "normal sample mean is near the distribution mean");
  }

  {
    rng stream = rng::for_stream(5, 2, stream_kind::generic);
    const factory::distribution dist{factory::triangular{0.0, 10.0, 3.0}};
    for (int i = 0; i < k_draws; ++i) {
      const double x = stream.sample(dist);
      require(x >= 0.0 && x <= 10.0,
              "triangular samples land in [lo, hi]");
    }
  }

  {
    rng stream = rng::for_stream(5, 3, stream_kind::generic);
    const factory::distribution dist{factory::log_normal{0.0, 1.0}};
    for (int i = 0; i < k_draws; ++i) {
      const double x = stream.sample(dist);
      require(x > 0.0 && std::isfinite(x),
              "log-normal samples are positive and finite");
    }
  }

  {
    rng stream = rng::for_stream(5, 4, stream_kind::generic);
    const factory::distribution dist{factory::empirical{{1.5, 2.5, 9.0}}};
    bool saw_first = false;
    bool saw_last = false;
    for (int i = 0; i < k_draws; ++i) {
      const double x = stream.sample(dist);
      require(x == 1.5 || x == 2.5 || x == 9.0,
              "empirical samples come from the sample set");
      saw_first = saw_first || x == 1.5;
      saw_last = saw_last || x == 9.0;
    }
    require(saw_first && saw_last, "empirical samples cover the set");
    rng empty = rng::for_stream(5, 5, stream_kind::generic);
    require(empty.sample(factory::distribution{factory::empirical{}}) ==
                0.0,
            "empty empirical distribution samples as 0");
  }

  // Distribution sampling is deterministic per stream, like raw draws.
  {
    rng a = rng::for_stream(21, 0, stream_kind::process_time);
    rng b = rng::for_stream(21, 0, stream_kind::process_time);
    const factory::distribution dist{factory::exponential{2.0}};
    for (int i = 0; i < 1000; ++i) {
      require(a.sample(dist) == b.sample(dist),
              "identically seeded streams sample identically");
    }
  }

  // ---- recorder --------------------------------------------------------

  const std::vector<factory::log_record> inputs = {
      {999, 10,
       factory::order_released{factory::order_id{"order-1"},
                                factory::item_id{"widget"}, 4}},
      {999, 11,
       factory::stock_changed{factory::buffer_id{"buffer-1"},
                               factory::item_id{"widget"}, 4, 4}},
      {999, 12,
       factory::job_created{factory::job_id{"job-1"},
                             factory::order_id{"order-1"}, 4}},
      {999, 13,
       factory::stock_changed{factory::buffer_id{"buffer-1"},
                               factory::item_id{"widget"}, -1, 3}},
      {999, 14,
       factory::order_completed{factory::order_id{"order-1"}, 4, true}},
      {999, 15,
       factory::stock_out{factory::buffer_id{"buffer-1"},
                           factory::item_id{"widget"}, 1}},
      {999, 16,
       factory::stock_changed{factory::buffer_id{"buffer-2"},
                               factory::item_id{"gadget"}, 7, 7}},
  };

  {
    collecting_sink downstream;
    factory::engine::recorder recorder{
        factory::engine::recorder_options{.keep_log = true,
                                          .downstream = &downstream}};
    require(recorder.next_seq() == 0, "recorder seq starts at 0");
    require(recorder.log().empty(), "recorder starts with an empty log");

    for (const auto &input : inputs) {
      recorder.on_record(input);
    }

    require(recorder.next_seq() == inputs.size(),
            "recorder seq counts every record");
    require(recorder.log().size() == inputs.size(),
            "kept log stores every record");
    require(downstream.records.size() == inputs.size(),
            "downstream receives every record");

    for (std::size_t i = 0; i < inputs.size(); ++i) {
      require(recorder.log()[i].seq == i,
              "stored seq is strictly increasing from 0");
      require(downstream.records[i].seq == i,
              "forwarded seq is strictly increasing from 0");
      require(downstream.records[i].time == inputs[i].time,
              "forwarded records arrive in order");
      require(downstream.records[i].paylod.index() ==
                  inputs[i].paylod.index(),
              "forwarded records carry the original payload");
    }

    const auto &counts = recorder.counts();
    require(counts.orders_released == 1, "order releases are counted");
    require(counts.orders_completed == 1, "order completions are counted");
    require(counts.orders_late == 1, "late completions are counted");
    require(counts.jobs_created == 1, "job creations are counted");
    require(counts.stock_changes == 3, "stock changes are counted");
    require(counts.stockout_events == 1, "stock-outs are counted");

    require(recorder.series().size() == 2,
            "stock series are tracked per (buffer, item)");
    const auto *widget = recorder.find_series(
        factory::buffer_id{"buffer-1"}, factory::item_id{"widget"});
    require(widget != nullptr, "widget series exists");
    require(widget->points.size() == 2, "widget series has both levels");
    require(widget->points[0].time == 11 && widget->points[0].level == 4,
            "first stock point records time and absolute level");
    require(widget->points[1].time == 13 && widget->points[1].level == 3,
            "second stock point records the new absolute level");
    require(recorder.find_series(factory::buffer_id{"buffer-1"},
                                 factory::item_id{"gadget"}) == nullptr,
            "unknown (buffer, item) has no series");

    std::vector<factory::log_record> drained = recorder.drain_log();
    require(drained.size() == inputs.size(),
            "drain_log returns the stored records");
    require(recorder.log().empty(), "drain_log empties the stored log");
    require(recorder.next_seq() == inputs.size(),
            "drain_log does not reset the seq counter");

    recorder.on_record(factory::log_record{
        0, 20,
        factory::order_cancelled{factory::order_id{"order-2"}}});
    require(recorder.log().size() == 1 &&
                recorder.log().front().seq == inputs.size(),
            "records after a drain continue the seq sequence");
    require(recorder.counts().orders_cancelled == 1,
            "accumulators keep updating after a drain");
  }

  {
    collecting_sink downstream;
    factory::engine::recorder recorder{
        factory::engine::recorder_options{.keep_log = false,
                                          .downstream = &downstream}};
    for (const auto &input : inputs) {
      recorder.on_record(input);
    }

    require(recorder.log().empty(),
            "keep_log=false retains no record storage");
    require(recorder.drain_log().empty(),
            "keep_log=false drains to an empty log");
    require(downstream.records.size() == inputs.size(),
            "keep_log=false still forwards every record");
    for (std::size_t i = 0; i < inputs.size(); ++i) {
      require(downstream.records[i].seq == i,
              "keep_log=false seq is still strictly increasing");
    }
    require(recorder.next_seq() == inputs.size(),
            "keep_log=false seq counter still advances");

    const auto *widget = recorder.find_series(
        factory::buffer_id{"buffer-1"}, factory::item_id{"widget"});
    require(widget != nullptr && widget->points.size() == 2 &&
                widget->points[0].level == 4 &&
                widget->points[1].level == 3,
            "keep_log=false still accumulates the stock series");
    require(recorder.counts().orders_released == 1 &&
                recorder.counts().orders_completed == 1 &&
                recorder.counts().stock_changes == 3,
            "keep_log=false still updates the counts");
  }
}
