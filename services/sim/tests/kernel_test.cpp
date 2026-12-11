// Smoke test for the simulation kernel: a block that reschedules itself until
// it asks the kernel to stop. Plain asserts (no test framework) so CI's
// `ctest --no-tests=error` gate can never pass vacuously.

#include "kernel/block.hpp"
#include "kernel/context.hpp"
#include "kernel/event.hpp"
#include "kernel/kernel.hpp"
#include "kernel/run_result.hpp"

#include <iostream>
#include <memory>

namespace {

class counting_block final : public sim::kernel::block {
public:
  void init(sim::kernel::context &ctx) override { ctx.schedule_self(5, 1); }

  void handle(sim::kernel::context &ctx, const sim::kernel::event &) override {
    ++count_;
    if (count_ < 3) {
      ctx.schedule_self(5, 1);
    } else {
      ctx.request_stop("done");
    }
  }

  void finish(sim::kernel::context &) override {}

  [[nodiscard]] int count() const { return count_; }

private:
  int count_{0};
};

bool check(bool condition, const char *what) {
  if (!condition) {
    std::cerr << "FAIL: " << what << '\n';
    return false;
  }
  return true;
}

} // namespace

int main() {
  bool ok = true;

  // An empty model stops immediately with an empty queue.
  {
    sim::kernel::kernel kernel;
    const sim::kernel::run_result result = kernel.run();
    ok &= check(result.reason == sim::kernel::stop_reason::queue_empty, "empty model reason");
    ok &= check(result.stats.events_dispatched == 0, "empty model events");
  }

  // Self-rescheduling block: 3 events at t=5, 10, 15, then a requested stop.
  {
    sim::kernel::kernel kernel;
    auto block = std::make_unique<counting_block>();
    counting_block *observed = block.get();
    kernel.add_block(std::move(block));

    const sim::kernel::run_result result = kernel.run();
    ok &= check(result.reason == sim::kernel::stop_reason::requested, "counting block reason");
    ok &= check(result.stats.events_dispatched == 3, "counting block events dispatched");
    ok &= check(result.stats.final_time == 15, "counting block final time");
    ok &= check(observed->count() == 3, "counting block handle count");
  }

  if (!ok) {
    return 1;
  }
  std::cout << "kernel_test: all checks passed\n";
  return 0;
}
