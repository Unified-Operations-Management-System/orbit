// Package simdomain holds the schematic/scenario domain model and its
// strict validation, plus event-payload validation. It mirrors the
// contract duplicated in openapi.yaml, the C++ model/parser straight:
// schemaVersion "1.0", 128x128 zero-based grid, part types
// source/processor/buffer/sink. No HTTP or CLI concerns live here.
package simdomain

import "encoding/json"

// MaxSafeInteger is the largest integer exactly representable in JSON
// consumers following IEEE-754 doubles (2^53 - 1).
const MaxSafeInteger = int64(1<<53 - 1)

// Scenario is the normalized (defaults applied) form of the optional
// Scenario section of a run request. Every field is optional on the wire;
// absent fields take the defaults in DefaultScenario.
type Scenario struct {
	HorizonDays int64              `json:"horizonDays"`
	WarmupDays  int64              `json:"warmupDays"`
	Seed        int64              `json:"seed"`
	Orders      []ScenarioOrder    `json:"orders"`
	Calendars   []ScenarioCalendar `json:"calendars"`
}

type ScenarioOrder struct {
	ID         string `json:"id"`
	Item       string `json:"item"`
	Quantity   int64  `json:"quantity"`
	ReleaseDay int64  `json:"releaseDay"`
	DueDay     *int64 `json:"dueDay,omitempty"`
	Priority   *int64 `json:"priority,omitempty"`
}

type ScenarioCalendar struct {
	BlockID    string           `json:"blockId"`
	PeriodDays int64            `json:"periodDays"`
	Windows    []ScenarioWindow `json:"windows"`
}

type ScenarioWindow struct {
	StartDay int64 `json:"startDay"`
	EndDay   int64 `json:"endDay"`
}

func DefaultScenario() Scenario {
	return Scenario{
		HorizonDays: 365,
		WarmupDays:  0,
		Seed:        1,
		Orders:      []ScenarioOrder{},
		Calendars:   []ScenarioCalendar{},
	}
}

type Schematic struct {
	SchemaVersion string       `json:"schemaVersion"`
	Grid          Grid         `json:"grid"`
	Blocks        []Block      `json:"blocks"`
	Connections   []Connection `json:"connections"`
}

type Grid struct {
	Columns          int    `json:"columns"`
	Rows             int    `json:"rows"`
	CoordinateSystem string `json:"coordinateSystem"`
}

type Block struct {
	ID       string      `json:"id"`
	Name     string      `json:"name"`
	Position Position    `json:"position"`
	Config   BlockConfig `json:"config"`
}

type Position struct {
	Column int `json:"column"`
	Row    int `json:"row"`
}

type BlockConfig struct {
	CapacityPerMinute float64           `json:"capacityPerMinute"`
	Enabled           bool              `json:"enabled"`
	Parts             []json.RawMessage `json:"parts,omitempty"`
}

type Connection struct {
	ID         string `json:"id"`
	From       string `json:"from"`
	To         string `json:"to"`
	DelayTicks int64  `json:"delayTicks,omitempty"`
}
