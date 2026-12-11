package simdomain

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
)

// ValidateScenario validates the optional Scenario section of a run
// request against the Schematic's Block ids. Any subset of the top-level
// fields may be present (absent fields take defaults); unknown keys at
// any level are rejected. All bounds violations are 400s. Calendar
// blockIds must additionally reference a block with an enabled
// processor part (processorBlockIDs), mirroring the CLI compile rule
// that only enabled processor blocks get a "<blockId>/resource".
func ValidateScenario(raw json.RawMessage, blockIDs map[string]struct{}, processorBlockIDs map[string]struct{}) (Scenario, error) {
	fail := func(message string) (Scenario, error) {
		return Scenario{}, errors.New(message)
	}
	fields, err := decodeScenarioObject(raw)
	if err != nil {
		return fail("Scenario must be an object.")
	}
	if !hasOnlyKeys(fields, "horizonDays", "warmupDays", "seed", "orders", "calendars") {
		return fail("Scenario contains an unsupported field.")
	}

	scen := DefaultScenario()
	if value, present := fields["horizonDays"]; present {
		horizon, err := scenarioInt(value)
		if err != nil || horizon < 1 {
			return fail("Scenario horizonDays must be an integer of at least 1.")
		}
		scen.HorizonDays = horizon
	}
	if value, present := fields["warmupDays"]; present {
		warmup, err := scenarioInt(value)
		if err != nil {
			return fail("Scenario warmupDays must be an integer.")
		}
		scen.WarmupDays = warmup
	}
	if scen.WarmupDays < 0 || scen.WarmupDays >= scen.HorizonDays {
		return fail("Scenario warmupDays must satisfy 0 <= warmupDays < horizonDays.")
	}
	if value, present := fields["seed"]; present {
		seed, err := scenarioInt(value)
		if err != nil || seed < 0 {
			return fail("Scenario seed must be an integer between 0 and 9007199254740991.")
		}
		scen.Seed = seed
	}

	if value, present := fields["orders"]; present {
		rawOrders, err := decodeScenarioArray(value)
		if err != nil {
			return fail("Scenario orders must be an array.")
		}
		orders := make([]ScenarioOrder, 0, len(rawOrders))
		seenIDs := make(map[string]struct{}, len(rawOrders))
		for _, rawOrder := range rawOrders {
			orderFields, err := decodeScenarioObject(rawOrder)
			if err != nil || !hasOnlyKeys(orderFields, "id", "item", "quantity", "releaseDay", "dueDay", "priority") {
				return fail("Scenario orders entries contain unsupported fields.")
			}
			order := ScenarioOrder{}
			idRaw, ok := orderFields["id"]
			if !ok {
				return fail("Scenario order id is required.")
			}
			id, err := scenarioString(idRaw)
			if err != nil {
				return fail("Scenario order id must be a non-empty string.")
			}
			order.ID = id
			if _, duplicate := seenIDs[id]; duplicate {
				return fail("Scenario order ids must be unique.")
			}
			seenIDs[id] = struct{}{}
			itemRaw, ok := orderFields["item"]
			if !ok {
				return fail("Scenario order item is required.")
			}
			item, err := scenarioString(itemRaw)
			if err != nil {
				return fail("Scenario order item must be a non-empty string.")
			}
			order.Item = item
			quantityRaw, ok := orderFields["quantity"]
			if !ok {
				return fail("Scenario order quantity is required.")
			}
			quantity, err := scenarioInt(quantityRaw)
			if err != nil || quantity < 1 {
				return fail("Scenario order quantity must be an integer of at least 1.")
			}
			order.Quantity = quantity
			releaseRaw, ok := orderFields["releaseDay"]
			if !ok {
				return fail("Scenario order releaseDay is required.")
			}
			releaseDay, err := scenarioInt(releaseRaw)
			if err != nil || releaseDay < 0 || releaseDay >= scen.HorizonDays {
				return fail("Scenario order releaseDay must satisfy 0 <= releaseDay < horizonDays.")
			}
			order.ReleaseDay = releaseDay
			if dueRaw, present := orderFields["dueDay"]; present {
				dueDay, err := scenarioInt(dueRaw)
				if err != nil || dueDay < releaseDay {
					return fail("Scenario order dueDay must not be before releaseDay.")
				}
				order.DueDay = &dueDay
			}
			if priorityRaw, present := orderFields["priority"]; present {
				priority, err := scenarioInt(priorityRaw)
				// The CLI narrows priority to int32; bound it here so an
				// out-of-range priority is a clean 400, not a CLI failure.
				if err != nil || priority < -2147483648 || priority > 2147483647 {
					return fail("Scenario order priority must fit in a 32-bit integer.")
				}
				order.Priority = &priority
			}
			orders = append(orders, order)
		}
		scen.Orders = orders
	}

	if value, present := fields["calendars"]; present {
		rawCalendars, err := decodeScenarioArray(value)
		if err != nil {
			return fail("Scenario calendars must be an array.")
		}
		calendars := make([]ScenarioCalendar, 0, len(rawCalendars))
		seenBlocks := make(map[string]struct{}, len(rawCalendars))
		for _, rawCalendar := range rawCalendars {
			calendarFields, err := decodeScenarioObject(rawCalendar)
			if err != nil || !HasExactKeys(calendarFields, "blockId", "periodDays", "windows") {
				return fail("Scenario calendars entries must have exactly blockId, periodDays, and windows.")
			}
			blockID, err := scenarioString(calendarFields["blockId"])
			if err != nil {
				return fail("Scenario calendar blockId must be a non-empty string.")
			}
			if _, known := blockIDs[blockID]; !known {
				return fail("Scenario calendar blockId must reference a schematic block.")
			}
			if _, hasProcessor := processorBlockIDs[blockID]; !hasProcessor {
				return fail("Scenario calendar blockId must reference a block with an enabled processor part.")
			}
			if _, duplicate := seenBlocks[blockID]; duplicate {
				return fail("Scenario calendar blockIds must be unique.")
			}
			seenBlocks[blockID] = struct{}{}
			periodDays, err := scenarioInt(calendarFields["periodDays"])
			if err != nil || periodDays < 1 {
				return fail("Scenario calendar periodDays must be an integer of at least 1.")
			}
			rawWindows, err := decodeScenarioArray(calendarFields["windows"])
			if err != nil {
				return fail("Scenario calendar windows must be an array.")
			}
			windows := make([]ScenarioWindow, 0, len(rawWindows))
			for _, rawWindow := range rawWindows {
				windowFields, err := decodeScenarioObject(rawWindow)
				if err != nil || !HasExactKeys(windowFields, "startDay", "endDay") {
					return fail("Scenario calendar windows must have exactly startDay and endDay.")
				}
				startDay, err := scenarioInt(windowFields["startDay"])
				if err != nil {
					return fail("Scenario calendar window startDay must be an integer.")
				}
				endDay, err := scenarioInt(windowFields["endDay"])
				if err != nil || startDay < 0 || startDay >= endDay || endDay > periodDays {
					return fail("Scenario calendar windows must satisfy 0 <= startDay < endDay <= periodDays.")
				}
				windows = append(windows, ScenarioWindow{StartDay: startDay, EndDay: endDay})
			}
			calendars = append(calendars, ScenarioCalendar{
				BlockID: blockID, PeriodDays: periodDays, Windows: windows,
			})
		}
		scen.Calendars = calendars
	}
	return scen, nil
}

func hasOnlyKeys(value map[string]json.RawMessage, keys ...string) bool {
	allowed := make(map[string]struct{}, len(keys))
	for _, key := range keys {
		allowed[key] = struct{}{}
	}
	for key := range value {
		if _, exists := allowed[key]; !exists {
			return false
		}
	}
	return true
}

func decodeScenarioObject(raw json.RawMessage) (map[string]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, errors.New("expected a JSON object")
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &object); err != nil || object == nil {
		return nil, errors.New("expected a JSON object")
	}
	return object, nil
}

func decodeScenarioArray(raw json.RawMessage) ([]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '[' {
		return nil, errors.New("expected a JSON array")
	}
	var array []json.RawMessage
	if err := json.Unmarshal(trimmed, &array); err != nil {
		return nil, errors.New("expected a JSON array")
	}
	if array == nil {
		array = []json.RawMessage{}
	}
	return array, nil
}

func scenarioInt(raw json.RawMessage) (int64, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, errors.New("null is not an integer")
	}
	var value int64
	if err := json.Unmarshal(raw, &value); err != nil ||
		value < -MaxSafeInteger || value > MaxSafeInteger {
		return 0, errors.New("not a safe integer")
	}
	return value, nil
}

func scenarioString(raw json.RawMessage) (string, error) {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil || strings.TrimSpace(value) == "" {
		return "", errors.New("not a non-empty string")
	}
	return value, nil
}
