#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace factory::cli {

struct arguments {
  std::optional<std::string> layout_json;
  bool layout_stdin{false};
  bool show_help{false};
  bool verify{false};
  // Emit diagnostics to stderr as one JSON object per line
  // ({severity,path,message,blockId?}) instead of human "error: ..."
  // lines. Exit codes are unchanged. Used by the Go API (U8).
  bool diagnostics_json{false};
};

struct argument_result {
  std::optional<arguments> value;
  std::string error;
};

[[nodiscard]] argument_result
parse_arguments(const std::vector<std::string_view> &values);

} // namespace factory::cli
