#pragma once

#include <cstdint>
#include <model/distribution.hpp>
#include <model/time.hpp>

namespace factory::engine {

// Which stochastic draw a stream feeds. One stream exists per
// (block_index, stream_kind) pair, so a block's process-time draws never
// advance its failure draws (and vice versa), and reordering one kind of
// draw cannot change another kind's sequence.
enum class stream_kind : std::uint64_t {
  process_time = 0,
  setup_time = 1,
  travel_time = 2,
  time_to_failure = 3,
  time_to_repair = 4,
  interarrival = 5,
  batch_size = 6,
  scrap = 7,
  generic = 8,
};

// Deterministic per-stream generator.
//
// Core draws are integer-only: next_u64() is a splitmix64 generator whose
// state advances by a fixed odd constant. No wall clock, no std::hash, and
// no platform floating point are involved in next_u64(), so a stream's
// sequence depends only on its seed.
//
// Streams are seeded by a splitmix64-style mix of
// (scenario_seed, block_index, kind); see for_stream().
class rng {
public:
  rng() = default;
  explicit rng(std::uint64_t seed) noexcept : _state(seed) {}

  // Stream seeded from (scenario_seed, block_index, kind). Two calls with
  // identical arguments produce identical sequences; changing any argument
  // produces an independent sequence.
  [[nodiscard]] static rng for_stream(std::uint64_t scenario_seed,
                                      std::uint64_t block_index,
                                      stream_kind kind);
  [[nodiscard]] static rng for_stream(std::uint64_t scenario_seed,
                                      std::uint64_t block_index,
                                      std::uint64_t kind);

  // Seed that for_stream(scenario_seed, block_index, kind) starts from.
  [[nodiscard]] static std::uint64_t seed_for_stream(
      std::uint64_t scenario_seed, std::uint64_t block_index,
      std::uint64_t kind) noexcept;

  [[nodiscard]] std::uint64_t next_u64() noexcept;
  // Uniform in [0, 1), derived from next_u64().
  [[nodiscard]] double next_double() noexcept;

  // Sample a distribution. Integer core draws are converted to double
  // only here, at the distribution layer.
  [[nodiscard]] double sample(const factory::distribution &dist) noexcept;

  // Pinned duration conversion (the one rule for every distribution):
  //   sampled duration = max(1, ceil(sample))
  // i.e. the model's time unit (its "day") is indivisible and a sampled
  // duration is never zero or negative. A normal distribution still
  // applies its own min clamp inside sample() before this conversion.
  [[nodiscard]] static time::duration
  duration_from_sample(double x) noexcept;
  [[nodiscard]] time::duration
  sample_duration_days(const factory::distribution &dist) noexcept;

  [[nodiscard]] std::uint64_t state() const noexcept { return _state; }

private:
  [[nodiscard]] double next_normal_z() noexcept;

  std::uint64_t _state{0};
};

} // namespace factory::engine
