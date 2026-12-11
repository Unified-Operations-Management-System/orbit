#pragma once

#include <model/schematic.hpp>

#include <optional>
#include <string>
#include <vector>

namespace factory {

// Structured verification diagnostic (U8). Severity is always "error"
// for verify_schematic_structured today; the field exists so the wire
// shape matches the general {severity,path,message,blockId?} contract
// shared with compile/parse diagnostics. block_id is set wherever the
// verifier already knows the offending block (unreachable source,
// destination, or assembler; capacity; incompatible connection's
// destination) and is empty otherwise (e.g. no source at all).
struct verify_diagnostic {
  std::string severity{"error"};
  std::string path;
  std::string message;
  std::optional<std::string> block_id;
};

[[nodiscard]] std::vector<verify_diagnostic>
verify_schematic_structured(const schematic &model);

// Legacy string API: the structured diagnostics' messages, in order.
[[nodiscard]] std::vector<std::string>
verify_schematic(const schematic &model);

} // namespace factory
