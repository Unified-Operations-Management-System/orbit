#include <engine/compile.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace factory::engine {
namespace {

using source_part = schematic_block_config::source_part;
using processor_part = schematic_block_config::processor_part;
using buffer_part = schematic_block_config::buffer_part;
using sink_part = schematic_block_config::sink_part;

struct block_parts {
  const source_part *source{nullptr};
  const processor_part *processor{nullptr};
  const buffer_part *buffer{nullptr};
  const sink_part *sink{nullptr};
};

struct enabled_block_info {
  const schematic_block *block{nullptr};
  std::size_t schematic_index{0};
  block_index index{invalid_block_index};
  block_parts parts;
  std::optional<buffer_index> explicit_buffer;
  std::optional<buffer_index> processor_input_buffer;
  std::optional<buffer_index> processor_output_buffer;
};

class schematic_compiler {
public:
  schematic_compiler(const schematic &model, compile_options options)
      : _model(model), _options(options) {}

  compile_result run() {
    validate_options();
    validate_block_ids();
    collect_enabled_blocks();

    // Intern items in first-seen order over the parts of enabled blocks
    // in schematic input order (processor: input before output).
    for (const enabled_block_info &info : _enabled) {
      intern_part_items(info);
    }
    _out.world.item_names = _item_names;
    _out.world.block_ids.reserve(_enabled.size());
    for (const enabled_block_info &info : _enabled) {
      _out.world.block_ids.push_back(info.block->id);
    }

    build_items();
    build_blocks();
    build_transports();
    group_buffers_by_block();

    _out.scenario.seed = _options.seed;
    _out.scenario.horizon = _options.horizon_days;
    _out.scenario.warmup = _options.warmup_days;
    _out.scenario.time_unit = time::time_unit::day;

    compile_result result;
    result.diagnostics = std::move(_diagnostics);
    if (!has_error(result.diagnostics)) {
      result.value = std::move(_out);
    }
    return result;
  }

private:
  const schematic &_model;
  compile_options _options;
  compiled_schematic _out;
  std::vector<diagnostic> _diagnostics;
  std::vector<enabled_block_info> _enabled;

  // Item interning tables, indexed by item_index.
  std::vector<std::string> _item_names;
  std::vector<bool> _item_sourced;
  std::vector<bool> _item_produced;
  std::vector<bool> _item_sunk;

  [[nodiscard]] static bool has_error(
      const std::vector<diagnostic> &diagnostics) {
    return std::any_of(diagnostics.begin(), diagnostics.end(),
                       [](const diagnostic &entry) {
                         return entry.sev == severity::error;
                       });
  }

  void add_diagnostic(severity sev, std::string path, std::string message) {
    _diagnostics.push_back(
        diagnostic{.sev = sev, .path = std::move(path),
                   .message = std::move(message)});
  }

  void error(std::string path, std::string message) {
    add_diagnostic(severity::error, std::move(path), std::move(message));
  }

  void warning(std::string path, std::string message) {
    add_diagnostic(severity::warning, std::move(path), std::move(message));
  }

  void validate_options() {
    if (_options.horizon_days <= 0) {
      error("$.horizonDays", "horizonDays must be greater than 0");
    }
    if (_options.warmup_days < 0) {
      error("$.warmupDays", "warmupDays must not be negative");
    } else if (_options.horizon_days > 0 &&
               _options.warmup_days >= _options.horizon_days) {
      error("$.warmupDays",
            "warmupDays must be less than horizonDays");
    }
  }

  void validate_block_ids() {
    for (std::size_t i = 0; i < _model.blocks.size(); ++i) {
      for (std::size_t j = 0; j < i; ++j) {
        if (_model.blocks[i].id == _model.blocks[j].id) {
          error("$.blocks[" + std::to_string(i) + "].id",
                "block id \"" + _model.blocks[i].id +
                    "\" duplicates an existing block ID");
          break;
        }
      }
    }
  }

  [[nodiscard]] static std::string
  block_path(std::size_t schematic_index, std::string_view suffix) {
    return "$.blocks[" + std::to_string(schematic_index) + "]" +
           std::string(suffix);
  }

  // Extract the (at most one parser-allowed) part of each type and check
  // the same invariants the schematic parser enforces, so hand-built
  // schematics get diagnostics instead of undefined compilation.
  block_parts collect_parts(const schematic_block &block,
                            std::size_t schematic_index) {
    block_parts parts;
    const std::string prefix =
        block_path(schematic_index, ".config.parts");
    for (const auto &part : block.config.parts) {
      if (const auto *source = std::get_if<source_part>(&part)) {
        if (parts.source != nullptr) {
          error(prefix, "block \"" + block.id +
                            "\" duplicates a source part");
        } else {
          parts.source = source;
        }
      } else if (const auto *processor =
                     std::get_if<processor_part>(&part)) {
        if (parts.processor != nullptr) {
          error(prefix, "block \"" + block.id +
                            "\" duplicates a processor part");
        } else {
          parts.processor = processor;
        }
      } else if (const auto *buffer = std::get_if<buffer_part>(&part)) {
        if (parts.buffer != nullptr) {
          error(prefix, "block \"" + block.id +
                            "\" duplicates a buffer part");
        } else {
          parts.buffer = buffer;
        }
      } else if (const auto *sink = std::get_if<sink_part>(&part)) {
        if (parts.sink != nullptr) {
          error(prefix,
                "block \"" + block.id + "\" duplicates a sink part");
        } else {
          parts.sink = sink;
        }
      }
    }
    validate_parts(block, schematic_index, parts);
    return parts;
  }

  void validate_parts(const schematic_block &block,
                      std::size_t schematic_index,
                      const block_parts &parts) {
    const std::string config_path =
        block_path(schematic_index, ".config");
    if (block.id.empty()) {
      error(block_path(schematic_index, ".id"),
            "block id must not be empty");
    }
    const double capacity = block.config.capacity_per_minute;
    if (!std::isfinite(capacity) || capacity < 0.0) {
      error(config_path + ".capacityPerMinute",
            "capacityPerMinute must be finite and non-negative");
    }

    const auto require_item = [&](const std::string &item,
                                  std::string_view field) {
      if (item.empty()) {
        error(config_path + ".parts",
              "block \"" + block.id + "\" part " + std::string(field) +
                  " must not be empty");
      }
    };

    if (parts.source != nullptr) {
      require_item(parts.source->item, "item");
      if (parts.source->quantity_per_cycle <= 0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" source quantityPerCycle must be positive");
      }
      if (parts.source->interval_ticks <= 0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" source intervalTicks must be positive");
      }
    }
    if (parts.processor != nullptr) {
      require_item(parts.processor->input_item, "inputItem");
      require_item(parts.processor->output_item, "outputItem");
      if (!parts.processor->input_item.empty() &&
          parts.processor->input_item == parts.processor->output_item) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" processor inputItem and outputItem must differ");
      }
      if (parts.processor->processing_ticks <= 0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" processor processingTicks must be positive");
      }
      if (!std::isfinite(parts.processor->scrap_percent) ||
          parts.processor->scrap_percent < 0.0 ||
          parts.processor->scrap_percent > 100.0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" processor scrapPercent must be between 0 and 100");
      }
    }
    if (parts.buffer != nullptr) {
      require_item(parts.buffer->item, "item");
      if (parts.buffer->capacity <= 0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" buffer capacity must be positive");
      } else if (parts.buffer->initial_stock < 0 ||
                 parts.buffer->initial_stock > parts.buffer->capacity) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" buffer initialStock must be between zero and "
                  "capacity");
      }
    }
    if (parts.sink != nullptr) {
      require_item(parts.sink->item, "item");
      if (parts.sink->quantity_per_cycle <= 0) {
        error(config_path + ".parts",
              "block \"" + block.id +
                  "\" sink quantityPerCycle must be positive");
      }
    }
  }

  void collect_enabled_blocks() {
    for (std::size_t i = 0; i < _model.blocks.size(); ++i) {
      const schematic_block &block = _model.blocks[i];
      if (!block.config.enabled) {
        continue;
      }
      enabled_block_info info;
      info.block = &block;
      info.schematic_index = i;
      info.index = static_cast<block_index>(_enabled.size());
      info.parts = collect_parts(block, i);
      _enabled.push_back(info);
    }
  }

  [[nodiscard]] item_index intern_item(std::string_view name) {
    for (std::size_t i = 0; i < _item_names.size(); ++i) {
      if (_item_names[i] == name) {
        return static_cast<item_index>(i);
      }
    }
    const auto index = static_cast<item_index>(_item_names.size());
    _item_names.emplace_back(name);
    _item_sourced.push_back(false);
    _item_produced.push_back(false);
    _item_sunk.push_back(false);
    return index;
  }

  [[nodiscard]] std::optional<item_index>
  find_item(std::string_view name) const {
    return _out.world.find_item(name);
  }

  void intern_part_items(const enabled_block_info &info) {
    for (const auto &part : info.block->config.parts) {
      if (const auto *source = std::get_if<source_part>(&part)) {
        _item_sourced[intern_item(source->item)] = true;
      } else if (const auto *processor =
                     std::get_if<processor_part>(&part)) {
        (void)intern_item(processor->input_item);
        _item_produced[intern_item(processor->output_item)] = true;
      } else if (const auto *buffer = std::get_if<buffer_part>(&part)) {
        (void)intern_item(buffer->item);
      } else if (const auto *sink = std::get_if<sink_part>(&part)) {
        _item_sunk[intern_item(sink->item)] = true;
      }
    }
  }

  void build_items() {
    _out.factory.items.reserve(_item_names.size());
    for (std::size_t i = 0; i < _item_names.size(); ++i) {
      _out.factory.items.push_back(item_def{
          .id = item_id{_item_names[i]},
          .name = _item_names[i],
          .unit = "",
          // Raw only when sourced and never produced by a processor;
          // finished exactly when sunk.
          .is_raw_material = _item_sourced[i] && !_item_produced[i],
          .is_finished_good = _item_sunk[i],
      });
    }
  }

  [[nodiscard]] static daily_gate_spec
  gate_for(const schematic_block &block) {
    daily_gate_spec gate;
    const double capacity = block.config.capacity_per_minute;
    if (std::isfinite(capacity) && capacity >= 0.0) {
      gate.rated_units_per_day = capacity;
      if (capacity >=
          static_cast<double>(std::numeric_limits<std::int64_t>::max())) {
        gate.max_units_per_day =
            std::numeric_limits<std::int64_t>::max();
      } else {
        gate.max_units_per_day =
            static_cast<std::int64_t>(std::floor(capacity));
      }
    }
    return gate;
  }

  [[nodiscard]] std::optional<buffer_index>
  find_buffer(std::string_view buffer_id) const {
    for (std::size_t i = 0; i < _out.factory.buffers.size(); ++i) {
      if (_out.factory.buffers[i].id.str() == buffer_id) {
        return static_cast<buffer_index>(i);
      }
    }
    return std::nullopt;
  }

  // Create (or reuse) a buffer. Reuse is by id; a synthesized id that
  // already exists for a different restricted item is disambiguated with
  // an item suffix so a block can emit more than one item. An existing
  // unrestricted buffer is upgraded in place when a restricted reuse
  // reaches it first. Factory and world buffers stay index-aligned.
  buffer_index ensure_buffer(std::string preferred_id,
                             const std::optional<std::string> &restricted,
                             item_index restricted_index,
                             std::optional<std::int64_t> capacity,
                             block_index block, std::int64_t initial_level,
                             bool explicit_buffer) {
    const auto restricted_matches = [&](const buffer_def &existing) {
      if (!existing.restricted_to.has_value()) {
        return !restricted.has_value();
      }
      return restricted.has_value() &&
             existing.restricted_to->str() == restricted.value();
    };

    std::string candidate = preferred_id;
    for (std::size_t suffix = 0;; ++suffix) {
      if (suffix == 1) {
        candidate = preferred_id + "/" +
                    (restricted.has_value() ? restricted.value()
                                            : std::string{"generic"});
      } else if (suffix > 1) {
        candidate = preferred_id + "/" +
                    (restricted.has_value() ? restricted.value()
                                            : std::string{"generic"}) +
                    "/" + std::to_string(suffix);
      }

      const auto found = find_buffer(candidate);
      if (!found.has_value()) {
        break;
      }
      buffer_def &existing = _out.factory.buffers[found.value()];
      if (restricted_matches(existing)) {
        if (!existing.restricted_to.has_value() && restricted.has_value()) {
          existing.restricted_to = item_id{restricted.value()};
          _out.world.buffers[found.value()].item = restricted_index;
        }
        return found.value();
      }
    }

    const auto index = static_cast<buffer_index>(_out.factory.buffers.size());
    _out.factory.buffers.push_back(buffer_def{
        .id = buffer_id{candidate},
        .name = candidate,
        .restricted_to = restricted.has_value()
                             ? std::optional<item_id>{item_id{restricted.value()}}
                             : std::nullopt,
        .capacity = capacity,
        .discipline = queue_discipline::fifo,
    });
    _out.world.buffers.push_back(buffer_world_spec{
        .block = block,
        .buffer_id = candidate,
        .item = restricted.has_value() ? restricted_index
                                       : invalid_item_index,
        .capacity = capacity,
        .initial_level = initial_level,
        .explicit_buffer = explicit_buffer,
    });
    return index;
  }

  buffer_index ensure_explicit_buffer(enabled_block_info &info) {
    const buffer_part &buffer = *info.parts.buffer;
    const auto item = find_item(buffer.item).value_or(invalid_item_index);
    return ensure_buffer(info.block->id + "/buffer", buffer.item, item,
                         buffer.capacity, info.index,
                         buffer.initial_stock, true);
  }

  buffer_index ensure_processor_buffer(enabled_block_info &info, bool input) {
    const processor_part &processor = *info.parts.processor;
    const std::string &item = input ? processor.input_item
                                    : processor.output_item;
    if (info.parts.buffer != nullptr && info.parts.buffer->item == item &&
        info.explicit_buffer.has_value()) {
      return info.explicit_buffer.value();
    }
    const auto item_index_value =
        find_item(item).value_or(invalid_item_index);
    return ensure_buffer(info.block->id + (input ? "/in" : "/out"), item,
                         item_index_value, std::nullopt, info.index, 0,
                         false);
  }

  void build_blocks() {
    for (enabled_block_info &info : _enabled) {
      const schematic_block &block = *info.block;
      block_world_spec spec{
          .index = info.index,
          .id = block.id,
          .name = block.name,
          .daily_gate = gate_for(block),
      };

      if (info.parts.buffer != nullptr) {
        info.explicit_buffer = ensure_explicit_buffer(info);
        const buffer_part &buffer = *info.parts.buffer;
        _out.scenario.init_state.buffers.push_back(buffer_level{
            .buffer = _out.factory.buffers[info.explicit_buffer.value()].id,
            .item = item_id{buffer.item},
            .quantity = buffer.initial_stock,
        });
      }

      if (info.parts.source != nullptr) {
        const source_part &source = *info.parts.source;
        spec.source = source_world_spec{
            .block = info.index,
            .item = find_item(source.item).value_or(invalid_item_index),
            .quantity_per_cycle = source.quantity_per_cycle,
            .interval_days = source.interval_ticks,
        };
      }

      if (info.parts.processor != nullptr) {
        build_processor(info, spec);
      }

      if (info.parts.sink != nullptr) {
        const sink_part &sink = *info.parts.sink;
        spec.sink = sink_world_spec{
            .block = info.index,
            .item = find_item(sink.item).value_or(invalid_item_index),
            .quantity_per_cycle = sink.quantity_per_cycle,
        };
      }

      _out.world.blocks.push_back(std::move(spec));
    }
  }

  void build_processor(enabled_block_info &info, block_world_spec &spec) {
    const schematic_block &block = *info.block;
    const processor_part &processor = *info.parts.processor;

    const std::string resource_name = block.id + "/resource";
    _out.factory.resources.push_back(resource_def{
        .id = resource_id{resource_name},
        .name = resource_name,
        .kind = resource_kind::machine,
        .units = 1,
        .calendar = std::nullopt,
        .failure = std::nullopt,
    });

    info.processor_input_buffer = ensure_processor_buffer(info, true);
    info.processor_output_buffer = ensure_processor_buffer(info, false);
    const buffer_id input_buffer =
        _out.factory
            .buffers[info.processor_input_buffer.value()]
            .id;
    const buffer_id output_buffer =
        _out.factory
            .buffers[info.processor_output_buffer.value()]
            .id;

    const double yield = 1.0 - processor.scrap_percent / 100.0;
    step_def step{
        .id = step_id{block.id + "/step"},
        .name = block.id + "/step",
        .eligible_resources = {resource_id{resource_name}},
        .process_time = constant{static_cast<double>(
            processor.processing_ticks)},
        .setup_time = std::nullopt,
        .input_buffer = input_buffer,
        .output_buffer = output_buffer,
        .consumes = {bom_line{
            .item = item_id{processor.input_item}, .quantity = 1}},
        .produces = {bom_line{
            .item = item_id{processor.output_item}, .quantity = 1}},
        .yield = yield,
    };
    _out.factory.routings.push_back(routing_def{
        .id = routing_id{block.id + "/routing"},
        .product = item_id{processor.output_item},
        .steps = {std::move(step)},
    });

    std::int32_t scrap_basis_points = 0;
    if (std::isfinite(processor.scrap_percent)) {
      const long long rounded =
          std::llround(processor.scrap_percent * 100.0);
      scrap_basis_points = static_cast<std::int32_t>(std::clamp<long long>(
          rounded, 0, 10000));
    }
    spec.processor = processor_world_spec{
        .block = info.index,
        .input_item =
            find_item(processor.input_item).value_or(invalid_item_index),
        .output_item =
            find_item(processor.output_item).value_or(invalid_item_index),
        .processing_days = processor.processing_ticks,
        .scrap_basis_points = scrap_basis_points,
        .yield_fraction = yield,
        .input_buffer = info.processor_input_buffer.value(),
        .output_buffer = info.processor_output_buffer.value(),
    };
  }

  [[nodiscard]] const schematic_block *
  find_block(std::string_view id) const {
    const auto found = std::find_if(
        _model.blocks.begin(), _model.blocks.end(),
        [&](const schematic_block &block) { return block.id == id; });
    return found == _model.blocks.end() ? nullptr : &*found;
  }

  [[nodiscard]] enabled_block_info *find_info(const schematic_block *block) {
    const auto found = std::find_if(
        _enabled.begin(), _enabled.end(), [&](const enabled_block_info &info) {
          return info.block == block;
        });
    return found == _enabled.end() ? nullptr : &*found;
  }

  [[nodiscard]] static bool accepts_item(const schematic_block &block,
                                         const std::string &item) {
    return std::any_of(
        block.config.parts.begin(), block.config.parts.end(),
        [&](const schematic_block_config::part &part) {
          if (const auto *processor =
                  std::get_if<processor_part>(&part)) {
            return processor->input_item == item;
          }
          if (const auto *buffer = std::get_if<buffer_part>(&part)) {
            return buffer->item == item;
          }
          if (const auto *sink = std::get_if<sink_part>(&part)) {
            return sink->item == item;
          }
          return false;
        });
  }

  [[nodiscard]] static bool has_accepting_part(
      const schematic_block &block) {
    return std::any_of(
        block.config.parts.begin(), block.config.parts.end(),
        [](const schematic_block_config::part &part) {
          return std::holds_alternative<processor_part>(part) ||
                 std::holds_alternative<buffer_part>(part) ||
                 std::holds_alternative<sink_part>(part);
        });
  }

  // Producer output items in part order, de-duplicated.
  [[nodiscard]] static std::vector<std::string>
  output_items(const schematic_block &block) {
    std::vector<std::string> items;
    const auto add = [&](const std::string &item) {
      if (std::find(items.begin(), items.end(), item) == items.end()) {
        items.push_back(item);
      }
    };
    for (const auto &part : block.config.parts) {
      if (const auto *source = std::get_if<source_part>(&part)) {
        add(source->item);
      } else if (const auto *processor =
                     std::get_if<processor_part>(&part)) {
        add(processor->output_item);
      } else if (const auto *buffer = std::get_if<buffer_part>(&part)) {
        add(buffer->item);
      }
    }
    return items;
  }

  buffer_index resolve_out_buffer(enabled_block_info &info,
                                  const std::string &item,
                                  item_index item_idx) {
    if (info.parts.buffer != nullptr && info.parts.buffer->item == item &&
        info.explicit_buffer.has_value()) {
      return info.explicit_buffer.value();
    }
    if (info.parts.processor != nullptr &&
        info.parts.processor->output_item == item &&
        info.processor_output_buffer.has_value()) {
      return info.processor_output_buffer.value();
    }
    return ensure_buffer(info.block->id + "/out", item, item_idx,
                         std::nullopt, info.index, 0, false);
  }

  buffer_index resolve_in_buffer(enabled_block_info &info,
                                 const std::string &item,
                                 item_index item_idx) {
    if (info.parts.buffer != nullptr && info.parts.buffer->item == item &&
        info.explicit_buffer.has_value()) {
      return info.explicit_buffer.value();
    }
    if (info.parts.processor != nullptr &&
        info.parts.processor->input_item == item &&
        info.processor_input_buffer.has_value()) {
      return info.processor_input_buffer.value();
    }
    if (info.parts.processor != nullptr &&
        info.parts.processor->output_item == item &&
        info.processor_output_buffer.has_value()) {
      return info.processor_output_buffer.value();
    }
    return ensure_buffer(info.block->id + "/in", item, item_idx,
                         std::nullopt, info.index, 0, false);
  }

  buffer_index resolve_fallback_out(enabled_block_info &info) {
    if (info.processor_output_buffer.has_value()) {
      return info.processor_output_buffer.value();
    }
    if (info.explicit_buffer.has_value()) {
      return info.explicit_buffer.value();
    }
    return ensure_buffer(info.block->id + "/out", std::nullopt,
                         invalid_item_index, std::nullopt, info.index, 0,
                         false);
  }

  buffer_index resolve_fallback_in(enabled_block_info &info) {
    if (info.processor_input_buffer.has_value()) {
      return info.processor_input_buffer.value();
    }
    if (info.explicit_buffer.has_value()) {
      return info.explicit_buffer.value();
    }
    return ensure_buffer(info.block->id + "/in", std::nullopt,
                         invalid_item_index, std::nullopt, info.index, 0,
                         false);
  }

  void build_transports() {
    for (std::size_t i = 0; i < _model.connections.size(); ++i) {
      const schematic_connection &connection = _model.connections[i];
      const std::string path =
          "$.connections[" + std::to_string(i) + "]";
      const schematic_block *from_block = find_block(connection.from);
      const schematic_block *to_block = find_block(connection.to);
      bool endpoint_error = false;
      if (from_block == nullptr) {
        error(path + ".from",
              "connection from references an unknown block");
        endpoint_error = true;
      }
      if (to_block == nullptr) {
        error(path + ".to",
              "connection to references an unknown block");
        endpoint_error = true;
      }
      if (endpoint_error) {
        continue;
      }
      if (!from_block->config.enabled || !to_block->config.enabled) {
        continue;
      }
      if (connection.delay_ticks < 1) {
        error(path + ".delayTicks",
              "delayTicks must be a positive safe integer");
        continue;
      }

      enabled_block_info *from_info = find_info(from_block);
      enabled_block_info *to_info = find_info(to_block);
      if (from_info == nullptr || to_info == nullptr) {
        continue;
      }

      // Prefer the first producer item the destination accepts,
      // mirroring the routing choice in verify.cpp.
      const std::vector<std::string> candidates =
          output_items(*from_block);
      std::optional<std::string> carried;
      for (const std::string &candidate : candidates) {
        if (accepts_item(*to_block, candidate)) {
          carried = candidate;
          break;
        }
      }

      item_index carried_index = invalid_item_index;
      buffer_index from_buffer = invalid_buffer_index;
      buffer_index to_buffer = invalid_buffer_index;
      if (carried.has_value()) {
        carried_index = find_item(carried.value())
                            .value_or(invalid_item_index);
        from_buffer =
            resolve_out_buffer(*from_info, carried.value(), carried_index);
        to_buffer =
            resolve_in_buffer(*to_info, carried.value(), carried_index);
      } else {
        // No determinable carried item. A legacy connection between
        // part-less blocks still compiles to a transport so its delay
        // (default 1 tick) is preserved; any other mismatch keeps the
        // transport but warns, leaving material verification to
        // verify_schematic.
        const bool legacy_like =
            candidates.empty() && !has_accepting_part(*to_block);
        if (!legacy_like) {
          warning(path, "Connection \"" + connection.id +
                            "\" does not carry an item accepted by its "
                            "destination; compiled to a fallback "
                            "transport.");
        }
        from_buffer = resolve_fallback_out(*from_info);
        to_buffer = resolve_fallback_in(*to_info);
      }

      _out.factory.transports.push_back(transport_def{
          .from = _out.factory.buffers[from_buffer].id,
          .to = _out.factory.buffers[to_buffer].id,
          .travel_time =
              constant{static_cast<double>(connection.delay_ticks)},
          .transporter = std::nullopt,
      });
      _out.world.pending_queues.push_back(pending_queue_spec{
          .connection_id = connection.id,
          .from_block = from_info->index,
          .to_block = to_info->index,
          .item = carried_index,
          .from_buffer = from_buffer,
          .to_buffer = to_buffer,
          .delay_days = connection.delay_ticks,
      });
    }
  }

  void group_buffers_by_block() {
    for (block_world_spec &block : _out.world.blocks) {
      block.buffers.clear();
      for (std::size_t i = 0; i < _out.world.buffers.size(); ++i) {
        if (_out.world.buffers[i].block == block.index) {
          block.buffers.push_back(static_cast<buffer_index>(i));
        }
      }
    }
  }
};

} // namespace

compile_result compile_schematic(const schematic &model,
                                 compile_options options) {
  return schematic_compiler{model, options}.run();
}

} // namespace factory::engine
