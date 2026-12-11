#include "arguments.hpp"

namespace factory::cli {

argument_result parse_arguments(const std::vector<std::string_view> &values) {
  arguments result;
  for (std::size_t i = 0; i < values.size(); ++i) {
    if (values[i] == "--help" || values[i] == "-h") {
      result.show_help = true;
      continue;
    }

    if (values[i] == "--verify") {
      if (result.verify)
        return {{}, "--verify may only be specified once"};
      result.verify = true;
      continue;
    }

    if (values[i] == "--diagnostics-json") {
      if (result.diagnostics_json)
        return {{}, "--diagnostics-json may only be specified once"};
      result.diagnostics_json = true;
      continue;
    }

    if (values[i] == "--layout-stdin") {
      if (result.layout_stdin)
        return {{}, "--layout-stdin may only be specified once"};
      if (result.layout_json)
        return {{}, "--layout-stdin cannot be combined with --layout-json"};
      result.layout_stdin = true;
      continue;
    }

    if (values[i] != "--layout-json")
      return {{}, "unknown argument: " + std::string(values[i])};

    if (result.layout_json)
      return {{}, "--layout-json may only be specified once"};
    if (result.layout_stdin)
      return {{}, "--layout-json cannot be combined with --layout-stdin"};

    if (i + 1 >= values.size())
      return {{}, "--layout-json requires a JSON value"};

    result.layout_json = std::string(values[++i]);
  }

  if (!result.show_help && !result.layout_json && !result.layout_stdin)
    return {{}, "missing required argument: --layout-json or --layout-stdin"};

  if (result.show_help &&
      (result.layout_json || result.layout_stdin || result.verify ||
       result.diagnostics_json))
    return {{}, "--help cannot be combined with any other argument"};

  return {std::move(result), {}};
}

} // namespace factory::cli
