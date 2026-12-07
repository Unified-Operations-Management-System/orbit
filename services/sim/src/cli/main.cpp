#include <api/serialize.hpp>
#include <api/verify.hpp>

#include "arguments.hpp"

#include <iostream>
#include <sstream>
#include <string_view>
#include <vector>

namespace {

void print_usage(std::ostream &output) {
  output << "Usage: factory_cli [--verify] --layout-json <schematic-json>\n"
            "       factory_cli [--verify] --layout-stdin < schematic.json\n"
            "       factory_cli --help\n";
}

} // namespace

int main(int argc, char **argv) {
  std::vector<std::string_view> values;
  values.reserve(static_cast<std::size_t>(argc > 1 ? argc - 1 : 0));
  for (int i = 1; i < argc; ++i)
    values.emplace_back(argv[i]);

  const factory::cli::argument_result parsed_arguments =
      factory::cli::parse_arguments(values);
  if (!parsed_arguments.value) {
    std::cerr << "error: " << parsed_arguments.error << '\n';
    print_usage(std::cerr);
    return 2;
  }

  if (parsed_arguments.value->show_help) {
    print_usage(std::cout);
    return 0;
  }

  std::string layout_json;
  if (parsed_arguments.value->layout_stdin) {
    std::ostringstream input;
    input << std::cin.rdbuf();
    if (std::cin.bad()) {
      std::cerr << "error: unable to read schematic from standard input\n";
      return 2;
    }
    layout_json = input.str();
  } else {
    layout_json = *parsed_arguments.value->layout_json;
  }

  const factory::parse_result<factory::schematic> parsed_schematic =
      factory::parse_schematic(layout_json);
  if (!parsed_schematic.value) {
    for (const factory::diagnostic &issue : parsed_schematic.diagnostics)
      std::cerr << "error: " << issue.path << ": " << issue.message << '\n';
    return 2;
  }

  if (parsed_arguments.value->verify) {
    const std::vector<std::string> issues =
        factory::verify_schematic(*parsed_schematic.value);
    if (!issues.empty()) {
      for (const std::string &issue : issues)
        std::cerr << "error: " << issue << '\n';
      return 1;
    }
    std::cout << "Schematic verified: "
              << parsed_schematic.value->blocks.size() << " blocks, "
              << parsed_schematic.value->connections.size()
              << " connections; enabled sources, material flow, assemblers, "
                 "and destinations are consistent.\n";
    return 0;
  }

  std::cerr << "Schematic parsed: " << parsed_schematic.value->blocks.size()
            << " blocks, " << parsed_schematic.value->connections.size()
            << " connections.\n";
  std::cerr << "warning: simulation runner is not implemented; "
               "returning an empty event stream\n";
  return 0;
}
