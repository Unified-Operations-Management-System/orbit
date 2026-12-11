#pragma once

// Umbrella header, retained in full deliberately: downstream
// consumers include it as the stable entry point, and its transitive
// includes are observable behaviour. Slimming it would save nothing
// measurable at this tree size and risks breaking existing
// includers, so it stays complete.

#include <api/serialize.hpp>
#include <api/simulator.hpp>
#include <model/commands.hpp>
#include <model/distribution.hpp>
#include <model/factory_def.hpp>
#include <model/ids.hpp>
#include <model/kpi.hpp>
#include <model/log.hpp>
#include <model/orders.hpp>
#include <model/policy.hpp>
#include <model/report.hpp>
#include <model/scenario.hpp>
#include <model/schematic.hpp>
#include <model/snapshot.hpp>
#include <model/time.hpp>
