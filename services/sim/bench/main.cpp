#include <api/serialize.hpp>
#include <api/simulator.hpp>
#include <api/verify.hpp>
#include <engine/compile.hpp>

#include <chrono>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <span>
#include <string>
#include <vector>

#ifdef __linux__
#include <sys/resource.h>
#endif

namespace {

// Streaming sink mirroring the CLI wire format: each record is
// renumbered with the next wire seq and serialized with to_ndjson;
// only the byte count is kept. Snapshot lines are emitted between
// days exactly as the CLI does.
class counting_sink final : public factory::event_sink {
public:
  void on_record(const factory::log_record &record) override {
    factory::log_record stamped = record;
    stamped.seq = _next_seq++;
    ++events_processed;
    ndjson_bytes +=
        factory::to_ndjson(std::span<const factory::log_record>{&stamped, 1})
            .size();
  }

  void emit_snapshot(const factory::snapshot &snap) {
    factory::log_record record;
    record.seq = _next_seq++;
    record.time = snap.time;
    record.paylod =
        factory::day_snapshot{snap.buffers, snap.resources, snap.jobs};
    ++snapshots;
    ndjson_bytes +=
        factory::to_ndjson(std::span<const factory::log_record>{&record, 1})
            .size();
  }

  std::uint64_t events_processed{0};
  std::uint64_t snapshots{0};
  std::uint64_t ndjson_bytes{0};

private:
  std::uint64_t _next_seq{0};
};

void print_usage(std::ostream &output) {
  output << "Usage: factory_bench <schematic.json>\n";
}

} // namespace

int main(int argc, char **argv) {
  if (argc != 2) {
    print_usage(std::cerr);
    return 2;
  }

  std::ifstream input(argv[1], std::ios::binary);
  if (!input) {
    std::cerr << "error: cannot open schematic file: " << argv[1] << '\n';
    return 2;
  }
  const std::string schematic_json{std::istreambuf_iterator<char>(input),
                                   std::istreambuf_iterator<char>()};
  if (input.bad()) {
    std::cerr << "error: failed to read schematic file: " << argv[1] << '\n';
    return 2;
  }

  const auto start = std::chrono::steady_clock::now();

  const factory::parse_result<factory::schematic> parsed =
      factory::parse_schematic(schematic_json);
  if (!parsed.value) {
    for (const factory::diagnostic &issue : parsed.diagnostics) {
      std::cerr << "error: " << issue.path << ": " << issue.message << '\n';
    }
    return 2;
  }

  const std::vector<std::string> issues =
      factory::verify_schematic(*parsed.value);
  if (!issues.empty()) {
    for (const std::string &issue : issues) {
      std::cerr << "error: " << issue << '\n';
    }
    return 1;
  }

  const factory::engine::compile_result compiled =
      factory::engine::compile_schematic(
          *parsed.value, factory::engine::compile_options{
                             .horizon_days = 365,
                             .warmup_days = 0,
                             .seed = 1});
  for (const factory::diagnostic &diagnostic : compiled.diagnostics) {
    std::cerr << (diagnostic.sev == factory::severity::error ? "error: "
                                                             : "warning: ")
              << diagnostic.path << ": " << diagnostic.message << '\n';
  }
  if (!compiled.value) {
    return 2;
  }

  counting_sink sink;
  factory::simulation sim(
      *compiled.value, factory::run_options{.snapshot_interval = 0,
                                            .keep_log = false,
                                            .compute_kpis = false,
                                            .sink = &sink});
  for (std::int64_t day = 1; day <= 365; ++day) {
    sim.run_until(day);
    sink.emit_snapshot(sim.snap());
  }

  const double wall_seconds =
      std::chrono::duration<double>(std::chrono::steady_clock::now() - start)
          .count();

  std::cout << "wall_seconds=" << std::fixed << std::setprecision(3)
            << wall_seconds << '\n'
            << "events_processed=" << sink.events_processed << '\n'
            << "snapshots=" << sink.snapshots << '\n'
            << "ndjson_bytes=" << sink.ndjson_bytes << '\n';

#ifdef __linux__
  struct rusage usage {};
  const long peak_rss_kb =
      getrusage(RUSAGE_SELF, &usage) == 0 ? usage.ru_maxrss : 0;
  std::cout << "peak_rss_kb=" << peak_rss_kb << '\n';
#else
  std::cout << "peak_rss_kb=0\n";
#endif
  return 0;
}
