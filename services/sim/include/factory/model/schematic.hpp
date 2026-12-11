#pragma once

#include <cstdint>
#include <string>
#include <variant>
#include <vector>

namespace factory {

struct schematic_position {
  std::int32_t column{0};
  std::int32_t row{0};
};

struct schematic_block_config {
  double capacity_per_minute{60.0};
  bool enabled{true};
  struct source_part {
    std::string item;
    std::int64_t quantity_per_cycle{1};
    std::int64_t interval_ticks{1};
  };
  struct processor_part {
    std::string input_item;
    std::string output_item;
    std::int64_t processing_ticks{1};
    double scrap_percent{0.0};
  };
  struct buffer_part {
    std::string item;
    std::int64_t capacity{1};
    std::int64_t initial_stock{0};
  };
  struct sink_part {
    std::string item;
    std::int64_t quantity_per_cycle{1};
  };
  using part = std::variant<source_part, processor_part, buffer_part,
                            sink_part>;
  std::vector<part> parts;
};

struct schematic_block {
  std::string id;
  std::string name;
  schematic_position position;
  schematic_block_config config;
};

struct schematic_connection {
  std::string id;
  std::string from;
  std::string to;
  std::int64_t delay_ticks{1};
};

struct schematic {
  std::string schema_version{"1.0"};
  std::int32_t columns{128};
  std::int32_t rows{128};
  std::string coordinate_system{"zero-based"};
  std::vector<schematic_block> blocks;
  std::vector<schematic_connection> connections;
};

} // namespace factory
