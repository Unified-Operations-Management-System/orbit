#include <api/verify.hpp>

#include <algorithm>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace factory {
namespace {

using block_ref = const schematic_block *;

bool accepts_item(block_ref block, const std::string &item) {
  return std::any_of(
      block->config.parts.begin(), block->config.parts.end(),
      [&](const schematic_block_config::part &part) {
        if (const auto *processor =
                std::get_if<schematic_block_config::processor_part>(&part))
          return processor->input_item == item;
        if (const auto *buffer =
                std::get_if<schematic_block_config::buffer_part>(&part))
          return buffer->item == item;
        if (const auto *sink =
                std::get_if<schematic_block_config::sink_part>(&part))
          return sink->item == item;
        return false;
      });
}

bool outputs_item(block_ref block, const std::string &item) {
  return std::any_of(
      block->config.parts.begin(), block->config.parts.end(),
      [&](const schematic_block_config::part &part) {
        if (const auto *source =
                std::get_if<schematic_block_config::source_part>(&part))
          return source->item == item;
        if (const auto *processor =
                std::get_if<schematic_block_config::processor_part>(&part))
          return processor->output_item == item;
        if (const auto *buffer =
                std::get_if<schematic_block_config::buffer_part>(&part))
          return buffer->item == item;
        return false;
      });
}

bool consumes_item(block_ref block, const std::string &item) {
  return std::any_of(
      block->config.parts.begin(), block->config.parts.end(),
      [&](const schematic_block_config::part &part) {
        const auto *sink =
            std::get_if<schematic_block_config::sink_part>(&part);
        return sink && sink->item == item;
      });
}

struct flow_state {
  block_ref block;
  std::string item;
};

struct flow_trace {
  std::set<std::pair<std::string, std::string>> processors;
  std::set<std::pair<std::string, std::string>> destinations;
};

flow_trace trace_flow(const schematic &model, block_ref start,
                      std::string item) {
  std::vector<flow_state> pending{{start, std::move(item)}};
  std::set<std::pair<std::string, std::string>> visited;
  flow_trace result;
  for (std::size_t cursor = 0; cursor < pending.size(); ++cursor) {
    const flow_state current = pending[cursor];
    if (!visited.emplace(current.block->id, current.item).second)
      continue;
    if (consumes_item(current.block, current.item))
      result.destinations.emplace(current.block->id, current.item);

    for (const auto &part : current.block->config.parts) {
      const auto *processor =
          std::get_if<schematic_block_config::processor_part>(&part);
      if (processor && processor->input_item == current.item) {
        result.processors.emplace(current.block->id, processor->input_item);
        pending.push_back({current.block, processor->output_item});
      }
    }

    if (!outputs_item(current.block, current.item))
      continue;
    for (const schematic_connection &connection : model.connections) {
      if (connection.from != current.block->id)
        continue;
      const auto destination = std::find_if(
          model.blocks.begin(), model.blocks.end(),
          [&](const schematic_block &candidate) {
            return candidate.id == connection.to && candidate.config.enabled;
          });
      if (destination != model.blocks.end() &&
          accepts_item(&*destination, current.item))
        pending.push_back({&*destination, current.item});
    }
  }
  return result;
}

[[nodiscard]] std::string block_path(const schematic &model,
                                     block_ref block) {
  std::size_t index = 0;
  for (const schematic_block &candidate : model.blocks) {
    if (&candidate == block)
      return "$.blocks[" + std::to_string(index) + "]";
    ++index;
  }
  return "$.blocks";
}

std::vector<verify_diagnostic> verify_flow(const schematic &model) {
  std::vector<verify_diagnostic> errors;
  std::vector<std::pair<block_ref, std::string>> sources;
  std::vector<std::pair<block_ref, std::string>> sinks;
  std::vector<std::pair<block_ref,
                        const schematic_block_config::processor_part *>>
      processors;

  for (const schematic_block &block : model.blocks) {
    if (!block.config.enabled)
      continue;
    if (block.config.capacity_per_minute <= 0.0)
      errors.push_back(verify_diagnostic{
          "error", block_path(model, &block) + ".config.capacityPerMinute",
          "Enabled block \"" + block.name +
              "\" must have positive capacity per minute.",
          block.id});
    for (const auto &part : block.config.parts) {
      if (const auto *source =
              std::get_if<schematic_block_config::source_part>(&part))
        sources.emplace_back(&block, source->item);
      if (std::holds_alternative<schematic_block_config::sink_part>(part))
        sinks.emplace_back(
            &block,
            std::get<schematic_block_config::sink_part>(part).item);
      if (const auto *processor =
              std::get_if<schematic_block_config::processor_part>(&part))
        processors.emplace_back(&block, processor);
    }
  }

  if (sources.empty())
    errors.push_back(verify_diagnostic{
        "error", "$.blocks",
        "Add at least one enabled Source that produces material.", std::nullopt});
  if (sinks.empty())
    errors.push_back(verify_diagnostic{
        "error", "$.blocks",
        "Add at least one enabled Destination that consumes product.",
        std::nullopt});
  if (sources.empty() || sinks.empty())
    return errors;

  std::set<std::pair<std::string, std::string>> reached_processors;
  std::set<std::pair<std::string, std::string>> reached_destinations;
  for (const auto &[source, source_item] : sources) {
    const flow_trace trace = trace_flow(model, source, source_item);
    reached_processors.insert(trace.processors.begin(), trace.processors.end());
    reached_destinations.insert(trace.destinations.begin(),
                                trace.destinations.end());
    if (trace.destinations.empty())
      errors.push_back(verify_diagnostic{
          "error", block_path(model, source),
          "Source \"" + source->name +
              "\" has no directed, material-compatible route to a Destination.",
          source->id});
  }

  for (const auto &[sink, item] : sinks) {
    if (!reached_destinations.contains({sink->id, item}))
      errors.push_back(verify_diagnostic{
          "error", block_path(model, sink),
          "Destination \"" + sink->name +
              "\" cannot be reached with its configured item.",
          sink->id});
  }

  for (const auto &[processor_block, processor] : processors) {
    if (!reached_processors.contains(
            {processor_block->id, processor->input_item})) {
      errors.push_back(verify_diagnostic{
          "error", block_path(model, processor_block),
          "Assembler \"" + processor_block->name +
              "\" cannot be reached with its configured input material.",
          processor_block->id});
      continue;
    }
    if (trace_flow(model, processor_block, processor->output_item)
            .destinations.empty())
      errors.push_back(verify_diagnostic{
          "error", block_path(model, processor_block),
          "Assembler \"" + processor_block->name +
              "\" output has no material-compatible route to a Destination.",
          processor_block->id});
  }
  return errors;
}

} // namespace

std::vector<verify_diagnostic>
verify_schematic_structured(const schematic &model) {
  std::vector<verify_diagnostic> errors = verify_flow(model);
  for (std::size_t connection_index = 0;
       connection_index < model.connections.size(); ++connection_index) {
    const schematic_connection &connection =
        model.connections[connection_index];
    const auto from = std::find_if(
        model.blocks.begin(), model.blocks.end(),
        [&](const schematic_block &block) {
          return block.id == connection.from && block.config.enabled;
        });
    const auto to = std::find_if(
        model.blocks.begin(), model.blocks.end(),
        [&](const schematic_block &block) {
          return block.id == connection.to && block.config.enabled;
        });
    if (from == model.blocks.end() || to == model.blocks.end())
      continue;

    const bool compatible = std::any_of(
        from->config.parts.begin(), from->config.parts.end(),
        [&](const schematic_block_config::part &part) {
          std::string item;
          if (const auto *source =
                  std::get_if<schematic_block_config::source_part>(&part))
            item = source->item;
          else if (const auto *processor =
                       std::get_if<schematic_block_config::processor_part>(
                           &part))
            item = processor->output_item;
          else if (const auto *buffer =
                       std::get_if<schematic_block_config::buffer_part>(&part))
            item = buffer->item;
          return !item.empty() && accepts_item(&*to, item);
        });
    if (!compatible)
      errors.push_back(verify_diagnostic{
          "error",
          "$.connections[" + std::to_string(connection_index) + "]",
          "Connection \"" + connection.id +
              "\" does not carry an item accepted by its destination.",
          connection.to});
  }
  return errors;
}

std::vector<std::string> verify_schematic(const schematic &model) {
  std::vector<std::string> errors;
  for (const verify_diagnostic &diagnostic :
       verify_schematic_structured(model))
    errors.push_back(diagnostic.message);
  return errors;
}

} // namespace factory
