package simdomain_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simdomain"
)

func TestGenerateDemoEventsUsesSampleMachinesWithoutEnabledBlocks(t *testing.T) {
	events, err := simdomain.GenerateDemoEvents(simdomain.Schematic{})
	if err != nil {
		t.Fatalf("generate demo events: %v", err)
	}
	if len(events) != 13 {
		t.Fatalf("got %d demo events, want 13", len(events))
	}
	encoded := make([]byte, 0)
	for _, event := range events {
		encoded = append(encoded, event...)
		encoded = append(encoded, '\n')
	}
	if _, err := simrunner.ParseEventStream(encoded); err != nil {
		t.Fatalf("generated events are invalid: %v", err)
	}
	if !strings.Contains(string(encoded), `"resource":"Cutter"`) ||
		!strings.Contains(string(encoded), `"resource":"Assembler"`) ||
		!strings.Contains(string(encoded), `"resource":"Packer"`) {
		t.Fatalf("demo events should include the sample production line: %s", encoded)
	}
}

func TestGenerateDemoEventsReactsToSchematic(t *testing.T) {
	part := func(s string) json.RawMessage { return json.RawMessage(s) }
	schematicA := simdomain.Schematic{
		Blocks: []simdomain.Block{
			{
				ID:       "b1",
				Name:     "Mill",
				Position: simdomain.Position{Column: 0, Row: 0},
				Config: simdomain.BlockConfig{Enabled: true, Parts: []json.RawMessage{
					part(`{"type":"source","item":"ore","quantityPerCycle":2,"intervalTicks":4}`),
					part(`{"type":"processor","inputItem":"ore","outputItem":"blank","processingTicks":3,"scrapPercent":0}`),
				}},
			},
			{
				ID:       "b2",
				Name:     "Lathe",
				Position: simdomain.Position{Column: 1, Row: 0},
				Config: simdomain.BlockConfig{Enabled: true, Parts: []json.RawMessage{
					part(`{"type":"processor","inputItem":"blank","outputItem":"gear","processingTicks":4,"scrapPercent":0}`),
				}},
			},
			{
				ID:       "b3",
				Name:     "Store",
				Position: simdomain.Position{Column: 2, Row: 0},
				Config: simdomain.BlockConfig{Enabled: true, Parts: []json.RawMessage{
					part(`{"type":"buffer","item":"gear","capacity":10,"initialStock":0}`),
				}},
			},
		},
		Connections: []simdomain.Connection{
			{ID: "w1", From: "b1", To: "b2", DelayTicks: 6},
			{ID: "w2", From: "b2", To: "b3", DelayTicks: 7},
		},
	}
	schematicB := simdomain.Schematic{
		Blocks: []simdomain.Block{
			{
				ID:       "c1",
				Name:     "Furnace",
				Position: simdomain.Position{Column: 0, Row: 0},
				Config: simdomain.BlockConfig{Enabled: true, Parts: []json.RawMessage{
					part(`{"type":"source","item":"bolts","quantityPerCycle":7,"intervalTicks":5}`),
					part(`{"type":"processor","inputItem":"bolts","outputItem":"frame","processingTicks":11,"scrapPercent":0}`),
				}},
			},
			{
				ID:       "c2",
				Name:     "Press",
				Position: simdomain.Position{Column: 0, Row: 1},
				Config:   simdomain.BlockConfig{Enabled: true, Parts: []json.RawMessage{}},
			},
			{
				ID:       "c3",
				Name:     "Bench",
				Position: simdomain.Position{Column: 0, Row: 2},
				Config:   simdomain.BlockConfig{Enabled: true},
			},
		},
	}

	eventsA, err := simdomain.GenerateDemoEvents(schematicA)
	if err != nil {
		t.Fatalf("generate demo events A: %v", err)
	}
	eventsB, err := simdomain.GenerateDemoEvents(schematicB)
	if err != nil {
		t.Fatalf("generate demo events B: %v", err)
	}
	if len(eventsA) != 13 || len(eventsB) != 13 {
		t.Fatalf("got %d and %d demo events, want 13 and 13", len(eventsA), len(eventsB))
	}

	encodeAll := func(events []json.RawMessage) []byte {
		var out []byte
		for _, event := range events {
			out = append(out, event...)
			out = append(out, '\n')
		}
		return out
	}
	encodedA, encodedB := encodeAll(eventsA), encodeAll(eventsB)
	if _, err := simrunner.ParseEventStream(encodedA); err != nil {
		t.Fatalf("events A are invalid: %v", err)
	}
	if _, err := simrunner.ParseEventStream(encodedB); err != nil {
		t.Fatalf("events B are invalid: %v", err)
	}

	type decoded struct {
		Seq     int64          `json:"seq"`
		Time    int64          `json:"time"`
		Type    string         `json:"type"`
		Payload map[string]any `json:"payload"`
	}
	decode := func(t *testing.T, encoded []byte) []decoded {
		t.Helper()
		var out []decoded
		for _, line := range strings.Split(strings.TrimSpace(string(encoded)), "\n") {
			var record decoded
			if err := json.Unmarshal([]byte(line), &record); err != nil {
				t.Fatalf("decode event: %v", err)
			}
			out = append(out, record)
		}
		return out
	}
	recordsA, recordsB := decode(t, encodedA), decode(t, encodedB)
	times := func(records []decoded) []int64 {
		var out []int64
		for _, record := range records {
			out = append(out, record.Time)
		}
		return out
	}
	timesA, timesB := times(recordsA), times(recordsB)
	same := len(timesA) == len(timesB)
	if same {
		for i := range timesA {
			if timesA[i] != timesB[i] {
				same = false
				break
			}
		}
	}
	if same {
		t.Fatalf("different schematics produced identical event times %v", timesA)
	}

	for _, want := range []string{`"resource":"Mill"`, `"resource":"Lathe"`, `"product":"ore"`, `"buffer":"Store"`, `"item":"gear"`} {
		if !strings.Contains(string(encodedA), want) {
			t.Fatalf("events A should contain %s: %s", want, encodedA)
		}
	}
	for _, want := range []string{`"resource":"Furnace"`, `"resource":"Press"`, `"product":"bolts"`, `"buffer":"raw-materials"`, `"buffer":"finished-goods"`} {
		if !strings.Contains(string(encodedB), want) {
			t.Fatalf("events B should contain %s: %s", want, encodedB)
		}
	}
	if strings.Contains(string(encodedA), `"resource":"Furnace"`) ||
		strings.Contains(string(encodedB), `"resource":"Mill"`) {
		t.Fatalf("resources leaked across schematics")
	}

	durationOfFirstStep := func(records []decoded) int64 {
		var start, finish int64 = -1, -1
		for _, record := range records {
			if record.Type == "step_started" {
				if step, _ := record.Payload["step"].(string); step == "Process 1" {
					start = record.Time
				}
			}
			if record.Type == "step_finished" {
				if step, _ := record.Payload["step"].(string); step == "Process 1" {
					finish = record.Time
				}
			}
		}
		return finish - start
	}
	if got := durationOfFirstStep(recordsA); got != 3 {
		t.Fatalf("first step duration A = %d, want 3 (processor processingTicks)", got)
	}
	if got := durationOfFirstStep(recordsB); got != 11 {
		t.Fatalf("first step duration B = %d, want 11 (processor processingTicks)", got)
	}
}
