#include <api/serialize.hpp>
#include <api/simulator.hpp>
#include <api/verify.hpp>
#include <engine/compile.hpp>

#include "arguments.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <map>
#include <optional>
#include <span>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

// ---------------------------------------------------------------------------
// CLI input contract (U7):
// - Bare schematic JSON (legacy): the whole input is a schematic.
// - Envelope JSON: {"schematic": {...}, "scenario": {...}} -- "scenario"
//   is optional; unknown envelope keys are rejected (exit 2).
// - --verify is schematic-only: it verifies the schematic part (bare, or
//   envelope.schematic) and intentionally does not parse or validate the
//   scenario section. Run mode verifies first (exit 1 on verification
//   diagnostics, as before), then validates the scenario (exit 2).
// - Scenario defaults when absent (or per-field when omitted):
//   horizonDays=365, warmupDays=0, seed=1, orders=[], calendars=[].
//   orders[]: {id, item, quantity>=1, releaseDay in [0,horizonDays),
//   dueDay? >= releaseDay, priority?}. calendars[]: {blockId, periodDays>=1,
//   windows: [{startDay, endDay}] with 0<=startDay<endDay<=periodDays}.
//   horizonDays>=1, 0<=warmupDays<horizonDays, 0<=seed<=2^53-1. Unknown
//   keys anywhere in the scenario are rejected (exit 2). Calendars map
//   onto the compiled resource "<blockId>/resource"; a blockId with no
//   such resource is rejected (exit 2).
// - Run mode streams NDJSON to stdout (diagnostics/summaries stay on
//   stderr): simulation day-by-day via run_until(day) + snap(), one
//   day_snapshot line after each day's events, then exactly one trailing
//   run_summary record (U8) after finish() computes KPIs. The simulation
//   is built with keep_log=false and compute_kpis=true plus a streaming
//   event_sink, so no log is retained in this process (drain_log() is
//   empty by design under keep_log=false; the sink is the streaming
//   drain, and KPIs come from the recorder accumulators). snapshot_interval=0 stops the
//   driver from accumulating its own snapshot history; the CLI takes a
//   fresh snap() per day instead. The CLI owns the wire seq counter (the
//   recorder keeps stamping its own seq internally), renumbering sink
//   events as they arrive and giving each day_snapshot the next number,
//   so seq is strictly increasing across the mixed stream and the
//   snapshot lands after that day's events; run_summary takes the next
//   number after finish() (time = horizon).
// - --diagnostics-json (U8): diagnostics go to stderr as JSON lines
//   {severity,path,message,blockId?} instead of human error lines;
//   exit codes and the --verify stdout success sentence are unchanged.
// ---------------------------------------------------------------------------

namespace {

void print_usage(std::ostream &output) {
  output << "Usage: factory_cli [--verify] [--diagnostics-json] "
            "--layout-json <schematic-json>\n"
            "       factory_cli [--verify] [--diagnostics-json] "
            "--layout-stdin < schematic.json\n"
            "       factory_cli --help\n"
            "Input may be a bare schematic or an envelope "
            "{\"schematic\": {...}, \"scenario\": {...}}.\n"
            "--diagnostics-json emits stderr diagnostics as JSON lines "
            "({\"severity\",\"path\",\"message\",\"blockId\"?}) instead of "
            "human error lines; exit codes are unchanged.\n";
}

// --- Minimal JSON reader for the CLI envelope/scenario framing. The
// schematic itself is parsed by factory::parse_schematic; this reader
// only locates the envelope parts (keeping value spans so the schematic
// substring can be handed over verbatim) and validates the scenario.
// ---

struct json_value {
  using array = std::vector<json_value>;
  using object = std::map<std::string, json_value, std::less<>>;
  using value_type =
      std::variant<std::nullptr_t, bool, double, std::string, array, object>;

  value_type value;
  std::size_t begin{0};
  std::size_t end{0};
};

constexpr std::size_t maximum_json_nesting_depth = 256;
constexpr double maximum_safe_integer = 9007199254740991.0;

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
    const std::size_t begin = _position;
    if (_position == _input.size())
      _fail("expected a JSON value");
    json_value result;
    switch (_input[_position]) {
    case '{':
      if (depth >= maximum_json_nesting_depth)
        _fail("maximum JSON nesting depth exceeded");
      result.value = _parse_object(depth);
      break;
    case '[':
      if (depth >= maximum_json_nesting_depth)
        _fail("maximum JSON nesting depth exceeded");
      result.value = _parse_array(depth);
      break;
    case '"':
      result.value = _parse_string();
      break;
    case 't':
      _parse_literal("true");
      result.value = true;
      break;
    case 'f':
      _parse_literal("false");
      result.value = false;
      break;
    case 'n':
      _parse_literal("null");
      result.value = nullptr;
      break;
    default:
      if (_input[_position] == '-' ||
          (_input[_position] >= '0' && _input[_position] <= '9')) {
        result.value = _parse_number();
      } else {
        _fail("expected a JSON value");
      }
    }
    result.begin = begin;
    result.end = _position;
    return result;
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
          if (_input.size() - _position < 6 || _input[_position] != '\\' ||
              _input[_position + 1] != 'u')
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

[[noreturn]] void fail_at(const std::string &path,
                           const std::string &message) {
  throw std::runtime_error(path + " " + message);
}

const json_object &as_object(const json_value &value,
                             const std::string &path) {
  if (const auto *result = std::get_if<json_object>(&value.value))
    return *result;
  fail_at(path, "must be an object");
}

const json_array &as_array(const json_value &value,
                           const std::string &path) {
  if (const auto *result = std::get_if<json_array>(&value.value))
    return *result;
  fail_at(path, "must be an array");
}

const json_value *find_key(const json_object &object, std::string_view key) {
  const auto found = object.find(key);
  return found == object.end() ? nullptr : &found->second;
}

const json_value &required_key(const json_object &object, std::string_view key,
                               const std::string &path) {
  if (const json_value *found = find_key(object, key))
    return *found;
  fail_at(path + "." + std::string(key), "is required");
}

void check_keys(const json_object &object,
                std::initializer_list<std::string_view> allowed,
                const std::string &path) {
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
      fail_at(path + "." + key, "is not allowed");
  }
}

std::int64_t as_safe_int(const json_value &value, const std::string &path) {
  const auto *number = std::get_if<double>(&value.value);
  if (number == nullptr)
    fail_at(path, "must be a number");
  if (std::trunc(*number) != *number || *number < -maximum_safe_integer ||
      *number > maximum_safe_integer)
    fail_at(path, "must be a safe integer");
  return static_cast<std::int64_t>(*number);
}

std::uint64_t as_safe_uint(const json_value &value,
                           const std::string &path) {
  const auto *number = std::get_if<double>(&value.value);
  if (number == nullptr)
    fail_at(path, "must be a number");
  if (std::trunc(*number) != *number || *number < 0.0 ||
      *number > maximum_safe_integer)
    fail_at(path, "must be an integer between 0 and 9007199254740991");
  return static_cast<std::uint64_t>(*number);
}

std::string as_nonempty_string(const json_value &value,
                               const std::string &path) {
  const auto *text = std::get_if<std::string>(&value.value);
  if (text == nullptr)
    fail_at(path, "must be a string");
  if (text->empty())
    fail_at(path, "must not be empty");
  return *text;
}

struct wire_order {
  std::string id;
  std::string item;
  std::int64_t quantity{1};
  std::int64_t release_day{0};
  std::optional<std::int64_t> due_day;
  std::int64_t priority{0};
};

struct wire_calendar {
  std::string block_id;
  std::int64_t period_days{1};
  std::vector<std::pair<std::int64_t, std::int64_t>> windows;
};

// Defaults: horizon 365, warmup 0, seed 1, no orders/calendars.
struct wire_scenario {
  std::int64_t horizon_days{365};
  std::int64_t warmup_days{0};
  std::uint64_t seed{1};
  std::vector<wire_order> orders;
  std::vector<wire_calendar> calendars;
};

wire_scenario parse_wire_scenario(const json_value &node) {
  const std::string base = "$.scenario";
  const json_object &object = as_object(node, base);
  check_keys(object,
             {"horizonDays", "warmupDays", "seed", "orders", "calendars"},
             base);

  wire_scenario result;
  if (const json_value *field = find_key(object, "horizonDays")) {
    result.horizon_days = as_safe_int(*field, base + ".horizonDays");
    if (result.horizon_days < 1)
      fail_at(base + ".horizonDays", "must be at least 1");
  }
  if (const json_value *field = find_key(object, "warmupDays")) {
    result.warmup_days = as_safe_int(*field, base + ".warmupDays");
  }
  if (result.warmup_days < 0)
    fail_at(base + ".warmupDays", "must not be negative");
  if (result.warmup_days >= result.horizon_days)
    fail_at(base + ".warmupDays", "must be less than horizonDays");
  if (const json_value *field = find_key(object, "seed")) {
    result.seed = as_safe_uint(*field, base + ".seed");
  }

  if (const json_value *field = find_key(object, "orders")) {
    const json_array &orders = as_array(*field, base + ".orders");
    for (std::size_t i = 0; i < orders.size(); ++i) {
      const std::string path = base + ".orders[" + std::to_string(i) + "]";
      const json_object &order_object = as_object(orders[i], path);
      check_keys(order_object,
                 {"id", "item", "quantity", "releaseDay", "dueDay",
                  "priority"},
                 path);
      wire_order order;
      order.id = as_nonempty_string(required_key(order_object, "id", path),
                                    path + ".id");
      order.item =
          as_nonempty_string(required_key(order_object, "item", path),
                             path + ".item");
      order.quantity = as_safe_int(required_key(order_object, "quantity", path),
                                   path + ".quantity");
      if (order.quantity < 1)
        fail_at(path + ".quantity", "must be at least 1");
      order.release_day =
          as_safe_int(required_key(order_object, "releaseDay", path),
                      path + ".releaseDay");
      if (order.release_day < 0 || order.release_day >= result.horizon_days)
        fail_at(path + ".releaseDay",
                "must be between 0 and horizonDays - 1");
      if (const json_value *due = find_key(order_object, "dueDay")) {
        order.due_day = as_safe_int(*due, path + ".dueDay");
        if (order.due_day.value() < order.release_day)
          fail_at(path + ".dueDay", "must not be before releaseDay");
      }
      if (const json_value *priority = find_key(order_object, "priority")) {
        order.priority = as_safe_int(*priority, path + ".priority");
        if (order.priority < -2147483648LL || order.priority > 2147483647LL)
          fail_at(path + ".priority", "must fit in a 32-bit integer");
      }
      for (const wire_order &seen : result.orders) {
        if (seen.id == order.id)
          fail_at(path + ".id", "duplicates an existing order ID");
      }
      result.orders.push_back(std::move(order));
    }
  }

  if (const json_value *field = find_key(object, "calendars")) {
    const json_array &calendars = as_array(*field, base + ".calendars");
    for (std::size_t i = 0; i < calendars.size(); ++i) {
      const std::string path = base + ".calendars[" + std::to_string(i) + "]";
      const json_object &calendar_object = as_object(calendars[i], path);
      check_keys(calendar_object, {"blockId", "periodDays", "windows"}, path);
      wire_calendar calendar;
      calendar.block_id =
          as_nonempty_string(required_key(calendar_object, "blockId", path),
                             path + ".blockId");
      calendar.period_days =
          as_safe_int(required_key(calendar_object, "periodDays", path),
                      path + ".periodDays");
      if (calendar.period_days < 1)
        fail_at(path + ".periodDays", "must be at least 1");
      const json_array &windows = as_array(
          required_key(calendar_object, "windows", path), path + ".windows");
      for (std::size_t w = 0; w < windows.size(); ++w) {
        const std::string window_path =
            path + ".windows[" + std::to_string(w) + "]";
        const json_object &window_object = as_object(windows[w], window_path);
        check_keys(window_object, {"startDay", "endDay"}, window_path);
        const std::int64_t start_day = as_safe_int(
            required_key(window_object, "startDay", window_path),
            window_path + ".startDay");
        const std::int64_t end_day = as_safe_int(
            required_key(window_object, "endDay", window_path),
            window_path + ".endDay");
        if (start_day < 0 || start_day >= end_day ||
            end_day > calendar.period_days)
          fail_at(window_path,
                  "must satisfy 0 <= startDay < endDay <= periodDays");
        calendar.windows.emplace_back(start_day, end_day);
      }
      for (const wire_calendar &seen : result.calendars) {
        if (seen.block_id == calendar.block_id)
          fail_at(path + ".blockId", "duplicates an existing calendar");
      }
      result.calendars.push_back(std::move(calendar));
    }
  }
  return result;
}

// --- Structured diagnostics (U8) ---------------------------------------
// With --diagnostics-json, every diagnostic line on stderr is one JSON
// object with exactly {severity, path, message} plus "blockId" when the
// producer knows the offending block. Without the flag the historical
// human lines are unchanged ("error: <path>: <message>" for factory
// diagnostics, "error: <message>" for verify diagnostics). Exit codes
// are identical in both modes (1 verify, 2 parse/compile/scenario).
// The Go API always passes --diagnostics-json and parses these lines.
[[nodiscard]] std::string json_quote(std::string_view value) {
  std::string result{"\""};
  constexpr std::array<char, 16> hex_digits{'0', '1', '2', '3', '4', '5',
                                            '6', '7', '8', '9', 'a', 'b',
                                            'c', 'd', 'e', 'f'};
  for (const unsigned char character : value) {
    switch (character) {
    case '"':
      result += "\\\"";
      break;
    case '\\':
      result += "\\\\";
      break;
    case '\b':
      result += "\\b";
      break;
    case '\f':
      result += "\\f";
      break;
    case '\n':
      result += "\\n";
      break;
    case '\r':
      result += "\\r";
      break;
    case '\t':
      result += "\\t";
      break;
    default:
      if (character < 0x20) {
        result += "\\u00";
        result.push_back(hex_digits[(character >> 4) & 0xf]);
        result.push_back(hex_digits[character & 0xf]);
      } else {
        result.push_back(static_cast<char>(character));
      }
    }
  }
  result.push_back('"');
  return result;
}

[[nodiscard]] std::string_view severity_name(factory::severity severity) {
  switch (severity) {
  case factory::severity::error:
    return "error";
  case factory::severity::warning:
    return "warning";
  case factory::severity::info:
    return "info";
  }
  return "info";
}

// Best-effort block attribution for factory diagnostics whose path is
// "$.blocks[<index>]...": the block id at that schematic index.
[[nodiscard]] std::optional<std::string>
block_id_for_path(std::string_view path, const factory::schematic &model) {
  constexpr std::string_view prefix = "$.blocks[";
  if (!path.starts_with(prefix))
    return std::nullopt;
  const std::size_t digits_begin = prefix.size();
  const std::size_t digits_end = path.find(']', digits_begin);
  if (digits_end == std::string_view::npos)
    return std::nullopt;
  std::size_t index = 0;
  for (const char character : path.substr(digits_begin, digits_end - digits_begin)) {
    if (character < '0' || character > '9')
      return std::nullopt;
    index = index * 10 + static_cast<std::size_t>(character - '0');
  }
  if (index >= model.blocks.size())
    return std::nullopt;
  return model.blocks[index].id;
}

class diagnostics_emitter {
public:
  explicit diagnostics_emitter(bool json_mode) : _json_mode(json_mode) {}

  void emit(std::string_view severity, std::string_view path,
            std::string_view message,
            const std::optional<std::string> &block_id,
            bool human_include_path) {
    if (_json_mode) {
      std::cerr << "{\"severity\":" << json_quote(severity)
                << ",\"path\":"
                << json_quote(path.empty() ? "$" : path)
                << ",\"message\":" << json_quote(message);
      if (block_id.has_value())
        std::cerr << ",\"blockId\":" << json_quote(block_id.value());
      std::cerr << "}\n";
      return;
    }
    std::cerr << (severity == "warning" ? "warning: "
                : severity == "info"    ? "info: "
                                        : "error: ");
    if (human_include_path && !path.empty())
      std::cerr << path << ": ";
    std::cerr << message << '\n';
  }

  void emit_factory(const factory::diagnostic &diagnostic,
                    std::optional<std::string> block_id = std::nullopt) {
    emit(severity_name(diagnostic.sev), diagnostic.path, diagnostic.message,
         block_id, true);
  }

  void emit_verify(const factory::verify_diagnostic &diagnostic) {
    emit(diagnostic.severity, diagnostic.path, diagnostic.message,
         diagnostic.block_id, false);
  }

  // For free-form error text (exceptions): a leading "$..." token, when
  // present, becomes the path; the remainder is the message.
  void emit_text(std::string_view full_message) {
    std::string path{"$"};
    std::string message{full_message};
    bool include_path = false;
    const std::size_t space = full_message.find(' ');
    if (space != std::string_view::npos &&
        full_message.substr(0, space).starts_with("$")) {
      path = std::string{full_message.substr(0, space)};
      message = std::string{full_message.substr(space + 1)};
      include_path = true;
    }
    emit("error", path, message, std::nullopt, include_path);
  }

private:
  bool _json_mode;
};

// Streaming sink: writes each recorder event as one NDJSON line with the
// next wire seq, and emits day_snapshot lines between days. See the file
// header for why the CLI (not the recorder) owns the wire seq.
class streaming_sink final : public factory::event_sink {
public:
  explicit streaming_sink(std::ostream &output) : _output(output) {}

  void on_record(const factory::log_record &record) override {
    factory::log_record stamped = record;
    stamped.seq = _next_seq++;
    _output << factory::to_ndjson(
        std::span<const factory::log_record>{&stamped, 1});
  }

  void emit_snapshot(const factory::snapshot &snap) {
    factory::log_record record;
    record.seq = _next_seq++;
    record.time = snap.time;
    record.paylod = factory::day_snapshot{snap.buffers, snap.resources,
                                          snap.jobs};
    _output << factory::to_ndjson(
        std::span<const factory::log_record>{&record, 1});
  }

  // The single trailing run_summary record, emitted after finish():
  // seq continues the wire counter, so any events flushed by finish()
  // itself still precede it.
  void emit_summary(const factory::run_report &report) {
    _output << factory::to_run_summary_ndjson(report, _next_seq++);
  }

private:
  std::ostream &_output;
  std::uint64_t _next_seq{0};
};

} // namespace

int main(int argc, char **argv) {
  std::vector<std::string_view> values;
  values.reserve(static_cast<std::size_t>(argc > 1 ? argc - 1 : 0));
  for (int i = 1; i < argc; ++i)
    values.emplace_back(argv[i]);

  // --diagnostics-json is honored even when argument parsing itself
  // fails (scan the raw values), so the Go API always receives JSON
  // diagnostic lines from its CLI invocations.
  const bool diagnostics_json_requested = std::any_of(
      values.begin(), values.end(),
      [](std::string_view value) { return value == "--diagnostics-json"; });
  diagnostics_emitter diagnostics(diagnostics_json_requested);

  const factory::cli::argument_result parsed_arguments =
      factory::cli::parse_arguments(values);
  if (!parsed_arguments.value) {
    diagnostics.emit_text(parsed_arguments.error);
    if (!diagnostics_json_requested)
      print_usage(std::cerr);
    return 2;
  }
  diagnostics = diagnostics_emitter(parsed_arguments.value->diagnostics_json);

  if (parsed_arguments.value->show_help) {
    print_usage(std::cout);
    return 0;
  }

  constexpr std::size_t maximum_input_bytes = 16 * 1024 * 1024;
  std::string layout_json;
  if (parsed_arguments.value->layout_stdin) {
    char buffer[8192];
    while (std::cin) {
      std::cin.read(buffer, sizeof(buffer));
      const std::streamsize count = std::cin.gcount();
      if (count <= 0)
        break;
      if (layout_json.size() >
          maximum_input_bytes - static_cast<std::size_t>(count)) {
        diagnostics.emit("error", "$",
                         "schematic input exceeds the 16 MiB size limit",
                         std::nullopt, false);
        return 2;
      }
      layout_json.append(buffer, static_cast<std::size_t>(count));
    }
    if (std::cin.bad()) {
      diagnostics.emit("error", "$",
                       "unable to read schematic from standard input",
                       std::nullopt, false);
      return 2;
    }
  } else {
    layout_json = *parsed_arguments.value->layout_json;
  }

  std::string schematic_json;
  try {
    const json_value root = json_parser{layout_json}.parse();
    const json_object &root_object = as_object(root, "$");
    const bool envelope = find_key(root_object, "schematic") != nullptr ||
                          find_key(root_object, "scenario") != nullptr;
    if (!envelope) {
      schematic_json = layout_json;
    } else {
      check_keys(root_object, {"schematic", "scenario"}, "$");
      const json_value &schematic_node =
          required_key(root_object, "schematic", "$");
      schematic_json = layout_json.substr(
          schematic_node.begin, schematic_node.end - schematic_node.begin);
    }
  } catch (const std::exception &error) {
    diagnostics.emit_text(error.what());
    return 2;
  }

  const factory::parse_result<factory::schematic> parsed_schematic =
      factory::parse_schematic(schematic_json);
  if (!parsed_schematic.value) {
    for (const factory::diagnostic &issue : parsed_schematic.diagnostics)
      diagnostics.emit_factory(issue);
    return 2;
  }

  const std::vector<factory::verify_diagnostic> issues =
      factory::verify_schematic_structured(*parsed_schematic.value);
  if (!issues.empty()) {
    for (const factory::verify_diagnostic &issue : issues)
      diagnostics.emit_verify(issue);
    return 1;
  }

  if (parsed_arguments.value->verify) {
    // Schematic-only mode: the scenario section (if any) is not parsed.
    std::cout << "Schematic verified: "
              << parsed_schematic.value->blocks.size() << " blocks, "
              << parsed_schematic.value->connections.size()
              << " connections; enabled sources, material flow, assemblers, "
                 "and destinations are consistent.\n";
    return 0;
  }

  wire_scenario scenario;
  try {
    const json_value root = json_parser{layout_json}.parse();
    const json_object &root_object = as_object(root, "$");
    if (const json_value *node = find_key(root_object, "scenario")) {
      scenario = parse_wire_scenario(*node);
    }
  } catch (const std::exception &error) {
    diagnostics.emit_text(error.what());
    return 2;
  }

  const factory::engine::compile_result compiled =
      factory::engine::compile_schematic(
          *parsed_schematic.value,
          factory::engine::compile_options{.horizon_days = scenario.horizon_days,
                                           .warmup_days = scenario.warmup_days,
                                           .seed = scenario.seed});
  for (const factory::diagnostic &diagnostic : compiled.diagnostics) {
    diagnostics.emit_factory(
        diagnostic,
        block_id_for_path(diagnostic.path, *parsed_schematic.value));
  }
  if (!compiled.value) {
    return 2;
  }

  factory::engine::compiled_schematic bundle = *compiled.value;
  bundle.scenario.orders.reserve(scenario.orders.size());
  for (const wire_order &order : scenario.orders) {
    bundle.scenario.orders.push_back(factory::order_release{
        .id = factory::order_id{order.id},
        .product = factory::item_id{order.item},
        .quantity = order.quantity,
        .release_at = order.release_day,
        .due = order.due_day,
        .priority = static_cast<int>(order.priority),
    });
  }
  for (std::size_t i = 0; i < scenario.calendars.size(); ++i) {
    const wire_calendar &calendar = scenario.calendars[i];
    const std::string resource_name = calendar.block_id + "/resource";
    const auto found = std::find_if(
        bundle.factory.resources.begin(), bundle.factory.resources.end(),
        [&](const factory::resource_def &resource) {
          return resource.id.str() == resource_name;
        });
    if (found == bundle.factory.resources.end()) {
      diagnostics.emit(
          "error",
          "$.scenario.calendars[" + std::to_string(i) + "].blockId",
          "calendar block \"" + calendar.block_id +
              "\" has no compiled processor resource \"" + resource_name +
              "\"",
          calendar.block_id, true);
      return 2;
    }
    factory::calendar mapped;
    mapped.period = calendar.period_days;
    mapped.windows.reserve(calendar.windows.size());
    for (const auto &[start_day, end_day] : calendar.windows) {
      mapped.windows.push_back(
          factory::shift_window{.start = start_day, .end = end_day});
    }
    found->calendar = std::move(mapped);
  }

  const std::vector<factory::diagnostic> model_diagnostics =
      factory::validate(bundle.factory, bundle.scenario);
  if (factory::has_errors(model_diagnostics)) {
    for (const factory::diagnostic &diagnostic : model_diagnostics) {
      if (diagnostic.sev == factory::severity::error)
        diagnostics.emit_factory(diagnostic);
    }
    return 2;
  }

  std::cerr << "Schematic parsed: " << parsed_schematic.value->blocks.size()
            << " blocks, " << parsed_schematic.value->connections.size()
            << " connections.\n";

  streaming_sink sink(std::cout);
  // compute_kpis=true (U8): finish() computes the KPI report from the
  // recorder accumulators (keep_log stays false; the streaming sink is
  // the drain). finish() is called after the day loop so the trailing
  // run_summary record carries the full-window KPIs and meta hashes.
  factory::simulation sim(
      bundle, factory::run_options{.snapshot_interval = 0,
                                   .keep_log = false,
                                   .compute_kpis = true,
                                   .sink = &sink});
  for (std::int64_t day = 1; day <= scenario.horizon_days; ++day) {
    sim.run_until(day);
    sink.emit_snapshot(sim.snap());
    std::cout.flush();
  }
  const factory::run_report report = sim.finish();
  sink.emit_summary(report);
  std::cout.flush();
  if (!std::cout) {
    diagnostics.emit_text("failed to write event stream");
    return 2;
  }
  return 0;
}
