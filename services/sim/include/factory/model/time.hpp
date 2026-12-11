#pragma once

#include <cstdint>

namespace factory::time {

using tick = std::int64_t;
using duration = std::int64_t;

// Time units for scenario/factory models.
//
// `day` is the canonical unit of a compiled schematic simulation: the
// schematic compiler (engine/compile.hpp) sets scenario time_unit to
// `day`, so one tick is one day, horizon/warmup are counts of days, and
// every distribution duration, transport delay, and calendar period is
// expressed in days. The older units remain for hand-built
// factory/scenario models that predate the compiler.
//
// Calendar semantics (factory::calendar in model/factory_def.hpp):
// - `period` is a duration in the model's time unit (days when the unit
//   is `day`).
// - Each window is a half-open interval [start, end) of tick offsets
//   within `period`: start is inclusive, end is exclusive, and offsets
//   repeat every period (offset = tick mod period, for period > 0).
//   A window with end <= start covers no ticks.
// - Windows in `calendar::windows` are the resource's working windows.
//   A down/off window overrides a working window: a tick covered by any
//   down/off window is off even if a working window also covers it.
//   (The current calendar struct carries only the working-window list;
//   down/off windows are a later model extension and must keep this
//   precedence when they are added.)
enum class time_unit { millisecond, second, minute, hour, day };

} // namespace factory::time
