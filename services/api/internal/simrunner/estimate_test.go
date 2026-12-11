package simrunner

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simdomain"
)

func mustSchematic(t *testing.T, js string) simdomain.Schematic {
	t.Helper()
	var model simdomain.Schematic
	if err := json.Unmarshal([]byte(js), &model); err != nil {
		t.Fatal(err)
	}
	return model
}

const smallSchematicJSON = `{
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {"id": "source", "name": "Source", "position": {"column": 0, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "source", "item": "ore", "quantityPerCycle": 2, "intervalTicks": 4}]}},
    {"id": "dest", "name": "Dest", "position": {"column": 1, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "sink", "item": "ore", "quantityPerCycle": 1}]}}
  ],
  "connections": [{"id": "c1", "from": "source", "to": "dest", "delayTicks": 1}]
}`

func TestEstimateOutputBytesSmallSchematicWithinBudget(t *testing.T) {
	model := mustSchematic(t, smallSchematicJSON)
	est := EstimateOutputBytes(model, simdomain.DefaultScenario())
	if est <= 0 || est > MaxOutputBytes {
		t.Fatalf("estimate = %d, want within (0, %d]", est, MaxOutputBytes)
	}
}

// A long intermediate item name is echoed by snapshot/stock lines on
// every simulated day. The estimator must fold processor input/output
// item lengths into its per-entry allowance, or the pre-flight check
// under-estimates by orders of magnitude (reproduced against the real
// CLI: a 50k intermediate item blows the 16 MiB cap while the old
// estimate reported ~6 MiB).
func TestEstimateOutputBytesCountsProcessorItemLengths(t *testing.T) {
	longItem := strings.Repeat("x", 50000)
	js := `{
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {"id": "source", "name": "Source", "position": {"column": 0, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "source", "item": "ore", "quantityPerCycle": 2, "intervalTicks": 4}]}},
    {"id": "p1", "name": "P1", "position": {"column": 1, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "processor", "inputItem": "ore", "outputItem": "` + longItem + `", "processingTicks": 1, "scrapPercent": 0}]}},
    {"id": "p2", "name": "P2", "position": {"column": 2, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "processor", "inputItem": "` + longItem + `", "outputItem": "plate", "processingTicks": 1, "scrapPercent": 0}]}},
    {"id": "dest", "name": "Dest", "position": {"column": 3, "row": 0},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "sink", "item": "plate", "quantityPerCycle": 1}]}}
  ],
  "connections": [
    {"id": "c1", "from": "source", "to": "p1", "delayTicks": 1},
    {"id": "c2", "from": "p1", "to": "p2", "delayTicks": 1},
    {"id": "c3", "from": "p2", "to": "dest", "delayTicks": 1}
  ]
}`
	model := mustSchematic(t, js)
	est := EstimateOutputBytes(model, simdomain.DefaultScenario())
	if est <= MaxOutputBytes {
		t.Fatalf("estimate = %d, want > %d budget for a 50k intermediate item over 365 days", est, MaxOutputBytes)
	}
}

func TestEstimateOutputBytesCountsOrderItemLengths(t *testing.T) {
	model := mustSchematic(t, smallSchematicJSON)
	scen := simdomain.DefaultScenario()
	longItem := strings.Repeat("y", 50000)
	scen.Orders = []simdomain.ScenarioOrder{
		{ID: "o1", Item: longItem, Quantity: 5, ReleaseDay: 0},
	}
	withLong := EstimateOutputBytes(model, scen)
	scen.Orders = []simdomain.ScenarioOrder{
		{ID: "o1", Item: "ore", Quantity: 5, ReleaseDay: 0},
	}
	plain := EstimateOutputBytes(model, scen)
	if withLong <= plain {
		t.Fatalf("long order item estimate %d should exceed plain %d", withLong, plain)
	}
}
