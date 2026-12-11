#include <api/serialize.hpp>

#include <charconv>
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>

namespace factory {

namespace {

struct json_value {
  using array = std::vector<json_value>;
  using object = std::map<std::string, json_value, std::less<>>;
  using value_type =
      std::variant<std::nullptr_t, bool, double, std::string, array, object>;

  value_type value;
};

constexpr std::size_t maximum_json_nesting_depth = 256;
constexpr std::size_t maximum_schematic_bytes = 16 * 1024 * 1024;

class json_parser {
public:
  explicit json_parser(std::string_view input) : _input(input) {}

  json_value parse() {
    json_value result = _parse_value(0);
    _skip_whitespace();
    if (_position != _input.size())
      _fail("unexpected characters after JSON value");
    return result;
  }

private:
  std::string_view _input;
  std::size_t _position{0};

  [[noreturn]] void _fail(std::string_view message) const {
    throw std::runtime_error(std::string(message) + " at byte " +
                             std::to_string(_position));
  }

  void _skip_whitespace() {
    while (_position < _input.size()) {
      const char c = _input[_position];
      if (c != ' ' && c != '\t' && c != '\n' && c != '\r')
        break;
      ++_position;
    }
  }

  bool _consume(char expected) {
    _skip_whitespace();
    if (_position == _input.size() || _input[_position] != expected)
      return false;
    ++_position;
    return true;
  }

  json_value _parse_value(std::size_t depth) {
    _skip_whitespace();
    if (_position == _input.size())
      _fail("expected a JSON value");

    switch (_input[_position]) {
    case '{':
      if (depth >= maximum_json_nesting_depth)
        _fail("maximum JSON nesting depth exceeded");
      return json_value{_parse_object(depth)};
    case '[':
      if (depth >= maximum_json_nesting_depth)
        _fail("maximum JSON nesting depth exceeded");
      return json_value{_parse_array(depth)};
    case '"':
      return json_value{_parse_string()};
    case 't':
      _parse_literal("true");
      return json_value{true};
    case 'f':
      _parse_literal("false");
      return json_value{false};
    case 'n':
      _parse_literal("null");
      return json_value{nullptr};
    default:
      if (_input[_position] == '-' ||
          (_input[_position] >= '0' && _input[_position] <= '9'))
        return json_value{_parse_number()};
      _fail("expected a JSON value");
    }
  }

  void _parse_literal(std::string_view literal) {
    if (_input.substr(_position, literal.size()) != literal)
      _fail("invalid JSON literal");
    _position += literal.size();
  }

  json_value::object _parse_object(std::size_t depth) {
    ++_position;
    json_value::object result;
    if (_consume('}'))
      return result;

    while (true) {
      _skip_whitespace();
      if (_position == _input.size() || _input[_position] != '"')
        _fail("expected an object key");
      std::string key = _parse_string();
      if (!_consume(':'))
        _fail("expected ':' after object key");
      json_value value = _parse_value(depth + 1);
      if (!result.emplace(std::move(key), std::move(value)).second)
        _fail("duplicate object key");
      if (_consume('}'))
        return result;
      if (!_consume(','))
        _fail("expected ',' or '}' in object");
    }
  }

  json_value::array _parse_array(std::size_t depth) {
    ++_position;
    json_value::array result;
    if (_consume(']'))
      return result;

    while (true) {
      result.push_back(_parse_value(depth + 1));
      if (_consume(']'))
        return result;
      if (!_consume(','))
        _fail("expected ',' or ']' in array");
    }
  }

  static void _append_utf8(std::string &output, std::uint32_t codepoint) {
    if (codepoint <= 0x7f) {
      output.push_back(static_cast<char>(codepoint));
    } else if (codepoint <= 0x7ff) {
      output.push_back(static_cast<char>(0xc0 | (codepoint >> 6)));
      output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
    } else if (codepoint <= 0xffff) {
      output.push_back(static_cast<char>(0xe0 | (codepoint >> 12)));
      output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f)));
      output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
    } else {
      output.push_back(static_cast<char>(0xf0 | (codepoint >> 18)));
      output.push_back(static_cast<char>(0x80 | ((codepoint >> 12) & 0x3f)));
      output.push_back(static_cast<char>(0x80 | ((codepoint >> 6) & 0x3f)));
      output.push_back(static_cast<char>(0x80 | (codepoint & 0x3f)));
    }
  }

  std::uint32_t _parse_hex_quad() {
    if (_input.size() - _position < 4)
      _fail("incomplete unicode escape");

    std::uint32_t value = 0;
    for (int i = 0; i < 4; ++i) {
      const char c = _input[_position++];
      value <<= 4;
      if (c >= '0' && c <= '9')
        value |= static_cast<std::uint32_t>(c - '0');
      else if (c >= 'a' && c <= 'f')
        value |= static_cast<std::uint32_t>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F')
        value |= static_cast<std::uint32_t>(c - 'A' + 10);
      else
        _fail("invalid unicode escape");
    }
    return value;
  }

  std::string _parse_string() {
    ++_position;
    std::string result;
    while (_position < _input.size()) {
      const unsigned char c =
          static_cast<unsigned char>(_input[_position++]);
      if (c == '"')
        return result;
      if (c < 0x20)
        _fail("unescaped control character in string");
      if (c != '\\') {
        if (c < 0x80) {
          result.push_back(static_cast<char>(c));
          continue;
        }

        const std::size_t start = _position - 1;
        std::uint32_t codepoint = 0;
        std::uint32_t minimum = 0;
        std::size_t continuation_count = 0;
        if (c >= 0xc2 && c <= 0xdf) {
          codepoint = c & 0x1f;
          minimum = 0x80;
          continuation_count = 1;
        } else if (c >= 0xe0 && c <= 0xef) {
          codepoint = c & 0x0f;
          minimum = 0x800;
          continuation_count = 2;
        } else if (c >= 0xf0 && c <= 0xf4) {
          codepoint = c & 0x07;
          minimum = 0x10000;
          continuation_count = 3;
        } else {
          _fail("invalid UTF-8 in string");
        }

        if (_input.size() - _position < continuation_count)
          _fail("incomplete UTF-8 sequence in string");
        for (std::size_t i = 0; i < continuation_count; ++i) {
          const unsigned char continuation =
              static_cast<unsigned char>(_input[_position++]);
          if ((continuation & 0xc0) != 0x80)
            _fail("invalid UTF-8 continuation byte");
          codepoint = (codepoint << 6) | (continuation & 0x3f);
        }
        if (codepoint < minimum || codepoint > 0x10ffff ||
            (codepoint >= 0xd800 && codepoint <= 0xdfff))
          _fail("invalid UTF-8 code point in string");
        result.append(_input.substr(start, continuation_count + 1));
        continue;
      }

      if (_position == _input.size())
        _fail("incomplete escape sequence");
      switch (_input[_position++]) {
      case '"':
      case '\\':
      case '/':
        result.push_back(_input[_position - 1]);
        break;
      case 'b':
        result.push_back('\b');
        break;
      case 'f':
        result.push_back('\f');
        break;
      case 'n':
        result.push_back('\n');
        break;
      case 'r':
        result.push_back('\r');
        break;
      case 't':
        result.push_back('\t');
        break;
      case 'u': {
        std::uint32_t codepoint = _parse_hex_quad();
        if (codepoint >= 0xd800 && codepoint <= 0xdbff) {
          if (_input.size() - _position < 6 ||
              _input[_position] != '\\' || _input[_position + 1] != 'u')
            _fail("high surrogate must be followed by a low surrogate");
          _position += 2;
          const std::uint32_t low = _parse_hex_quad();
          if (low < 0xdc00 || low > 0xdfff)
            _fail("invalid low surrogate");
          codepoint =
              0x10000 + ((codepoint - 0xd800) << 10) + (low - 0xdc00);
        } else if (codepoint >= 0xdc00 && codepoint <= 0xdfff) {
          _fail("unexpected low surrogate");
        }
        _append_utf8(result, codepoint);
        break;
      }
      default:
        _fail("invalid escape sequence");
      }
    }
    _fail("unterminated string");
  }

  double _parse_number() {
    const std::size_t start = _position;
    if (_input[_position] == '-')
      ++_position;
    if (_position == _input.size())
      _fail("incomplete number");

    if (_input[_position] == '0') {
      ++_position;
      if (_position < _input.size() && _input[_position] >= '0' &&
          _input[_position] <= '9')
        _fail("leading zero in number");
    } else {
      if (_input[_position] < '1' || _input[_position] > '9')
        _fail("invalid number");
      while (_position < _input.size() && _input[_position] >= '0' &&
             _input[_position] <= '9')
        ++_position;
    }

    if (_position < _input.size() && _input[_position] == '.') {
      ++_position;
      const std::size_t fraction_start = _position;
      while (_position < _input.size() && _input[_position] >= '0' &&
             _input[_position] <= '9')
        ++_position;
      if (_position == fraction_start)
        _fail("fraction requires at least one digit");
    }

    if (_position < _input.size() &&
        (_input[_position] == 'e' || _input[_position] == 'E')) {
      ++_position;
      if (_position < _input.size() &&
          (_input[_position] == '+' || _input[_position] == '-'))
        ++_position;
      const std::size_t exponent_start = _position;
      while (_position < _input.size() && _input[_position] >= '0' &&
             _input[_position] <= '9')
        ++_position;
      if (_position == exponent_start)
        _fail("exponent requires at least one digit");
    }

    double result = 0.0;
    const auto parsed =
        std::from_chars(_input.data() + start, _input.data() + _position,
                        result, std::chars_format::general);
    if (parsed.ec != std::errc{} || !std::isfinite(result))
      _fail("number is outside the supported range");
    return result;
  }
};

using json_object = json_value::object;
using json_array = json_value::array;

const json_object &_as_object(const json_value &value, std::string_view path) {
  if (const auto *result = std::get_if<json_object>(&value.value))
    return *result;
  throw std::runtime_error(std::string(path) + " must be an object");
}

const json_array &_as_array(const json_value &value, std::string_view path) {
  if (const auto *result = std::get_if<json_array>(&value.value))
    return *result;
  throw std::runtime_error(std::string(path) + " must be an array");
}

const json_value &_required(const json_object &object, std::string_view key,
                            std::string_view path) {
  const auto found = object.find(key);
  if (found == object.end())
    throw std::runtime_error(std::string(path) + "." + std::string(key) +
                             " is required");
  return found->second;
}

void _check_keys(const json_object &object,
                 std::initializer_list<std::string_view> allowed,
                 std::string_view path) {
  for (const auto &[key, value] : object) {
    (void)value;
    bool found = false;
    for (const std::string_view candidate : allowed) {
      if (key == candidate) {
        found = true;
        break;
      }
    }
    if (!found)
      throw std::runtime_error(std::string(path) + "." + key +
                               " is not allowed");
  }
}

std::string _as_string(const json_value &value, std::string_view path) {
  if (const auto *result = std::get_if<std::string>(&value.value))
    return *result;
  throw std::runtime_error(std::string(path) + " must be a string");
}

double _as_number(const json_value &value, std::string_view path) {
  if (const auto *result = std::get_if<double>(&value.value))
    return *result;
  throw std::runtime_error(std::string(path) + " must be a number");
}

bool _as_bool(const json_value &value, std::string_view path) {
  if (const auto *result = std::get_if<bool>(&value.value))
    return *result;
  throw std::runtime_error(std::string(path) + " must be a boolean");
}

std::int32_t _as_grid_coordinate(const json_value &value,
                                 std::string_view path) {
  const double number = _as_number(value, path);
  if (std::trunc(number) != number || number < 0.0 || number > 127.0)
    throw std::runtime_error(std::string(path) +
                             " must be an integer between 0 and 127");
  return static_cast<std::int32_t>(number);
}

schematic _parse_schematic(const json_value &root) {
  const json_object &root_object = _as_object(root, "$");
  _check_keys(root_object,
              {"schemaVersion", "grid", "blocks", "connections"}, "$");

  schematic result;
  result.schema_version =
      _as_string(_required(root_object, "schemaVersion", "$"),
                 "$.schemaVersion");
  if (result.schema_version != "1.0")
    throw std::runtime_error("$.schemaVersion must be \"1.0\"");

  const json_object &grid =
      _as_object(_required(root_object, "grid", "$"), "$.grid");
  _check_keys(grid, {"columns", "rows", "coordinateSystem"}, "$.grid");
  const double columns =
      _as_number(_required(grid, "columns", "$.grid"), "$.grid.columns");
  const double rows =
      _as_number(_required(grid, "rows", "$.grid"), "$.grid.rows");
  const std::string coordinate_system =
      _as_string(_required(grid, "coordinateSystem", "$.grid"),
                 "$.grid.coordinateSystem");
  if (columns != 128.0 || rows != 128.0)
    throw std::runtime_error("$.grid columns and rows must both be 128");
  if (coordinate_system != "zero-based")
    throw std::runtime_error(
        "$.grid.coordinateSystem must be \"zero-based\"");
  result.columns = static_cast<std::int32_t>(columns);
  result.rows = static_cast<std::int32_t>(rows);
  result.coordinate_system = coordinate_system;

  const json_array &blocks =
      _as_array(_required(root_object, "blocks", "$"), "$.blocks");
  std::map<std::string, schematic_position, std::less<>> block_positions;
  std::map<std::string, std::size_t, std::less<>> occupied_cells;
  result.blocks.reserve(blocks.size());

  for (std::size_t i = 0; i < blocks.size(); ++i) {
    const std::string path = "$.blocks[" + std::to_string(i) + "]";
    const json_object &block = _as_object(blocks[i], path);
    _check_keys(block, {"id", "name", "position", "config"}, path);

    schematic_block parsed;
    parsed.id = _as_string(_required(block, "id", path), path + ".id");
    parsed.name = _as_string(_required(block, "name", path), path + ".name");
    if (parsed.id.empty())
      throw std::runtime_error(path + ".id must not be empty");
    if (parsed.name.empty())
      throw std::runtime_error(path + ".name must not be empty");

    const json_object &position =
        _as_object(_required(block, "position", path), path + ".position");
    _check_keys(position, {"column", "row"}, path + ".position");
    parsed.position.column = _as_grid_coordinate(
        _required(position, "column", path + ".position"),
        path + ".position.column");
    parsed.position.row = _as_grid_coordinate(
        _required(position, "row", path + ".position"),
        path + ".position.row");

    const json_object &config =
        _as_object(_required(block, "config", path), path + ".config");
    _check_keys(config, {"capacityPerMinute", "enabled", "parts"},
                path + ".config");
    parsed.config.capacity_per_minute = _as_number(
        _required(config, "capacityPerMinute", path + ".config"),
        path + ".config.capacityPerMinute");
    if (parsed.config.capacity_per_minute < 0.0)
      throw std::runtime_error(path +
                               ".config.capacityPerMinute must be non-negative");
    parsed.config.enabled = _as_bool(
        _required(config, "enabled", path + ".config"),
        path + ".config.enabled");
    if (const auto parts_field = config.find("parts");
        parts_field != config.end()) {
      const json_array &parts =
          _as_array(parts_field->second, path + ".config.parts");
      std::map<std::string, bool, std::less<>> part_types;
      parsed.config.parts.reserve(parts.size());
      for (std::size_t part_index = 0; part_index < parts.size();
           ++part_index) {
        const std::string part_path =
            path + ".config.parts[" + std::to_string(part_index) + "]";
        const json_object &part = _as_object(parts[part_index], part_path);
        const std::string type =
            _as_string(_required(part, "type", part_path), part_path + ".type");
        if (part_types.contains(type))
          throw std::runtime_error(part_path + ".type duplicates a part");

        const auto positive_integer = [&](const json_object &object,
                                          std::string_view key) {
          const std::string field_path =
              part_path + "." + std::string(key);
          const double value =
              _as_number(_required(object, key, part_path), field_path);
          if (std::trunc(value) != value || value <= 0.0 ||
              value > 9007199254740991.0)
            throw std::runtime_error(field_path +
                                     " must be a positive safe integer");
          return static_cast<std::int64_t>(value);
        };
        const auto item_name = [&](const json_object &object,
                                   std::string_view key) {
          const std::string field_path =
              part_path + "." + std::string(key);
          const std::string value =
              _as_string(_required(object, key, part_path), field_path);
          if (value.empty())
            throw std::runtime_error(field_path + " must not be empty");
          return value;
        };

        if (type == "source") {
          _check_keys(part, {"type", "item", "quantityPerCycle",
                             "intervalTicks"}, part_path);
          parsed.config.parts.emplace_back(
              schematic_block_config::source_part{
                  item_name(part, "item"),
                  positive_integer(part, "quantityPerCycle"),
                  positive_integer(part, "intervalTicks")});
        } else if (type == "processor") {
          _check_keys(part, {"type", "inputItem", "outputItem",
                             "processingTicks", "scrapPercent"}, part_path);
          const std::string input_item = item_name(part, "inputItem");
          const std::string output_item = item_name(part, "outputItem");
          if (input_item == output_item)
            throw std::runtime_error(
                part_path + ".inputItem and outputItem must differ");
          const double scrap_percent = _as_number(
              _required(part, "scrapPercent", part_path),
              part_path + ".scrapPercent");
          if (scrap_percent < 0.0 || scrap_percent > 100.0)
            throw std::runtime_error(part_path +
                                     ".scrapPercent must be between 0 and 100");
          parsed.config.parts.emplace_back(
              schematic_block_config::processor_part{
                  input_item, output_item,
                  positive_integer(part, "processingTicks"), scrap_percent});
        } else if (type == "buffer") {
          _check_keys(part,
                      {"type", "item", "capacity", "initialStock"},
                      part_path);
          const std::int64_t capacity = positive_integer(part, "capacity");
          const double raw_stock = _as_number(
              _required(part, "initialStock", part_path),
              part_path + ".initialStock");
          if (std::trunc(raw_stock) != raw_stock || raw_stock < 0.0 ||
              raw_stock > 9007199254740991.0 ||
              raw_stock > static_cast<double>(capacity))
            throw std::runtime_error(part_path +
                                     ".initialStock must be between zero and capacity");
          parsed.config.parts.emplace_back(
              schematic_block_config::buffer_part{
                  item_name(part, "item"), capacity,
                  static_cast<std::int64_t>(raw_stock)});
        } else if (type == "sink") {
          _check_keys(part, {"type", "item", "quantityPerCycle"}, part_path);
          parsed.config.parts.emplace_back(
              schematic_block_config::sink_part{
                  item_name(part, "item"),
                  positive_integer(part, "quantityPerCycle")});
        } else {
          throw std::runtime_error(part_path + ".type is not supported");
        }
        part_types.emplace(type, true);
      }
    }

    const std::string cell =
        std::to_string(parsed.position.column) + "," +
        std::to_string(parsed.position.row);
    if (block_positions.contains(parsed.id))
      throw std::runtime_error(path + ".id duplicates an existing block ID");
    if (occupied_cells.contains(cell))
      throw std::runtime_error(path + ".position duplicates an occupied cell");

    block_positions.emplace(parsed.id, parsed.position);
    occupied_cells.emplace(cell, i);
    result.blocks.push_back(std::move(parsed));
  }

  const json_array &connections =
      _as_array(_required(root_object, "connections", "$"), "$.connections");
  std::map<std::string, bool, std::less<>> connection_ids;
  std::map<std::string, bool, std::less<>> connected_pairs;
  result.connections.reserve(connections.size());

  for (std::size_t i = 0; i < connections.size(); ++i) {
    const std::string path = "$.connections[" + std::to_string(i) + "]";
    const json_object &connection = _as_object(connections[i], path);
    _check_keys(connection, {"id", "from", "to", "delayTicks"}, path);

    schematic_connection parsed;
    parsed.id =
        _as_string(_required(connection, "id", path), path + ".id");
    parsed.from =
        _as_string(_required(connection, "from", path), path + ".from");
    parsed.to = _as_string(_required(connection, "to", path), path + ".to");
    if (const auto delay = connection.find("delayTicks");
        delay != connection.end()) {
      const double value = _as_number(delay->second, path + ".delayTicks");
      if (std::trunc(value) != value || value < 1.0 ||
          value > 9007199254740991.0)
        throw std::runtime_error(
            path + ".delayTicks must be a positive safe integer");
      parsed.delay_ticks = static_cast<std::int64_t>(value);
    }
    if (parsed.id.empty())
      throw std::runtime_error(path + ".id must not be empty");
    if (parsed.from.empty() || parsed.to.empty())
      throw std::runtime_error(path + " endpoints must not be empty");
    if (parsed.from == parsed.to)
      throw std::runtime_error(path + " cannot connect a block to itself");
    if (!block_positions.contains(parsed.from))
      throw std::runtime_error(path + ".from references an unknown block");
    if (!block_positions.contains(parsed.to))
      throw std::runtime_error(path + ".to references an unknown block");

    if (connection_ids.contains(parsed.id))
      throw std::runtime_error(path + ".id duplicates an existing connection ID");
    const std::string pair =
        parsed.from < parsed.to ? parsed.from + "\n" + parsed.to
                                : parsed.to + "\n" + parsed.from;
    if (connected_pairs.contains(pair))
      throw std::runtime_error(
          path + " duplicates an existing connection between the same blocks");

    connection_ids.emplace(parsed.id, true);
    connected_pairs.emplace(pair, true);
    result.connections.push_back(std::move(parsed));
  }

  return result;
}

} // namespace

parse_result<schematic> parse_schematic(std::string_view json) {
  parse_result<schematic> result;
  if (json.size() > maximum_schematic_bytes) {
    result.diagnostics.push_back(
        diagnostic{severity::error, "$",
                   "schematic JSON exceeds the 16 MiB size limit"});
    return result;
  }
  try {
    result.value = _parse_schematic(json_parser{json}.parse());
  } catch (const std::exception &error) {
    const std::string message = error.what();
    const std::size_t path_end = message.find_first_of(" \t\n");
    const std::string path =
        !message.empty() && message.front() == '$'
            ? message.substr(0, path_end)
            : "$";
    result.diagnostics.push_back(diagnostic{severity::error, path, message});
  }
  return result;
}

} // namespace factory
