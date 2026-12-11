#include <engine/rng.hpp>

#include <cmath>
#include <cstdint>
#include <limits>
#include <numbers>
#include <type_traits>
#include <utility>
#include <variant>

namespace factory::engine {
namespace {

constexpr std::uint64_t k_splitmix_gamma{0x9e3779b97f4a7c15ULL};

// splitmix64 finalizer: a bijective mix of a 64-bit word.
[[nodiscard]] constexpr std::uint64_t mix64(std::uint64_t x) noexcept {
  x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
  x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
  return x ^ (x >> 31);
}

} // namespace

std::uint64_t rng::seed_for_stream(std::uint64_t scenario_seed,
                                   std::uint64_t block_index,
                                   std::uint64_t kind) noexcept {
  // Sequential splitmix64-style mixing: each component is folded in with
  // its own mix, so changing the seed, the block, or the kind all yield
  // an unrelated starting state.
  std::uint64_t h = mix64(scenario_seed + k_splitmix_gamma);
  h = mix64(h ^ block_index);
  h = mix64(h ^ (kind * k_splitmix_gamma));
  return h;
}

rng rng::for_stream(std::uint64_t scenario_seed, std::uint64_t block_index,
                    std::uint64_t kind) {
  return rng(seed_for_stream(scenario_seed, block_index, kind));
}

rng rng::for_stream(std::uint64_t scenario_seed, std::uint64_t block_index,
                    stream_kind kind) {
  return for_stream(scenario_seed, block_index,
                    static_cast<std::uint64_t>(kind));
}

std::uint64_t rng::next_u64() noexcept {
  std::uint64_t z = (_state += k_splitmix_gamma);
  return mix64(z);
}

double rng::next_double() noexcept {
  // Top 53 bits scaled into [0, 1); the scale is a power of two, so the
  // conversion is exact and platform-independent.
  constexpr double scale{1.0 / 9007199254740992.0}; // 2^-53
  return static_cast<double>(next_u64() >> 11) * scale;
}

double rng::next_normal_z() noexcept {
  // Box-Muller (cosine half); consumes exactly two draws.
  const double u1 = 1.0 - next_double(); // (0, 1]
  const double u2 = next_double();       // [0, 1)
  const double radius = std::sqrt(-2.0 * std::log(u1));
  const double theta = 2.0 * std::numbers::pi * u2;
  return radius * std::cos(theta);
}

double rng::sample(const factory::distribution &dist) noexcept {
  return std::visit(
      [this](const auto &d) noexcept -> double {
        using dist_t = std::decay_t<decltype(d)>;

        if constexpr (std::is_same_v<dist_t, factory::constant>) {
          return d.value;
        } else if constexpr (std::is_same_v<dist_t, factory::uniform>) {
          double lo = d.lo;
          double hi = d.hi;
          if (hi < lo) {
            std::swap(lo, hi);
          }
          if (!(hi > lo)) {
            return lo;
          }
          return lo + next_double() * (hi - lo);
        } else if constexpr (std::is_same_v<dist_t, factory::exponential>) {
          if (!(d.mean > 0.0)) {
            return 0.0;
          }
          // 1 - u is in (0, 1], so the logarithm is finite and <= 0.
          return -d.mean * std::log(1.0 - next_double());
        } else if constexpr (std::is_same_v<dist_t, factory::normal>) {
          const double stddev = d.stddev > 0.0 ? d.stddev : 0.0;
          const double x = d.mean + stddev * next_normal_z();
          if (std::isnan(x) || x < d.min) {
            return d.min;
          }
          return x;
        } else if constexpr (std::is_same_v<dist_t, factory::triangular>) {
          double lo = d.lo;
          double hi = d.hi;
          if (hi < lo) {
            std::swap(lo, hi);
          }
          if (!(hi > lo)) {
            return lo;
          }
          double mode = d.mode;
          if (mode < lo) {
            mode = lo;
          } else if (mode > hi) {
            mode = hi;
          }
          const double u = next_double();
          const double mode_at = (mode - lo) / (hi - lo);
          if (u < mode_at) {
            return lo + std::sqrt(u * (hi - lo) * (mode - lo));
          }
          return hi - std::sqrt((1.0 - u) * (hi - lo) * (hi - mode));
        } else if constexpr (std::is_same_v<dist_t, factory::log_normal>) {
          const double sigma = d.sigma > 0.0 ? d.sigma : 0.0;
          return std::exp(d.mu + sigma * next_normal_z());
        } else { // factory::empirical
          if (d.samples.empty()) {
            return 0.0;
          }
          const auto index = static_cast<std::size_t>(
              next_u64() % static_cast<std::uint64_t>(d.samples.size()));
          return d.samples[index];
        }
      },
      dist);
}

time::duration rng::duration_from_sample(double x) noexcept {
  // Pinned rule: max(1, ceil(x)). NaN and non-positive samples count as
  // the minimum duration; samples past the representable range saturate.
  if (std::isnan(x) || x <= 1.0) {
    return 1;
  }
  if (x >= static_cast<double>(std::numeric_limits<time::duration>::max())) {
    return std::numeric_limits<time::duration>::max();
  }
  return static_cast<time::duration>(std::ceil(x));
}

time::duration
rng::sample_duration_days(const factory::distribution &dist) noexcept {
  return duration_from_sample(sample(dist));
}

} // namespace factory::engine
