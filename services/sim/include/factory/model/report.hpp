#pragma once

#include <cstdint>
#include <model/kpi.hpp>
#include <model/log.hpp>
#include <model/snapshot.hpp>
#include <model/time.hpp>
#include <string>
#include <string_view>
#include <vector>

namespace factory {

// Constant library version stamped into run_metadata by finish() and
// the invalid-input report path, and carried on the wire as
// meta.libraryVersion in the trailing run_summary record (U8).
inline constexpr std::string_view k_library_version{"1.0.0"};

enum class run_status { completed, aborted, invalid_input };

enum class severity { error, warning, info };

struct diagnostic {
  severity sev{severity::info};
  std::string path;
  std::string message;
};

struct run_metadata {
  std::string schema_version;
  std::string library_version;
  std::string model_hash;
  std::string scenario_hash;
  std::uint64_t seed{0};
  time::tick end_time{0};
  std::uint64_t events_processed{0};
  run_status status{run_status::completed};
};

struct run_report {
  run_metadata meta;
  std::vector<log_record> log;
  std::vector<snapshot> snapshots;
  kpi_report kpis;
  std::vector<diagnostic> diagnostics;
};

} // namespace factory
