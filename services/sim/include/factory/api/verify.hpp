#pragma once

#include <model/schematic.hpp>

#include <string>
#include <vector>

namespace factory {

[[nodiscard]] std::vector<std::string>
verify_schematic(const schematic &model);

} // namespace factory
