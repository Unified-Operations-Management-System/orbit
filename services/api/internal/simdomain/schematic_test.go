package simdomain

import (
	"strings"
	"testing"
)

const validSchematicJSON = `{
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [{
    "id": "source",
    "name": "Source",
    "position": {"column": 1, "row": 2},
    "config": {"capacityPerMinute": 60, "enabled": true, "parts": []}
  }],
  "connections": []
}`

func TestValidateSchematic(t *testing.T) {
	tests := []struct {
		name string
		json string
		ok   bool
	}{
		{name: "valid", json: validSchematicJSON, ok: true},
		{name: "legacy block config without parts", json: strings.Replace(validSchematicJSON, `, "parts": []`, "", 1), ok: true},
		{name: "missing required config", json: strings.Replace(validSchematicJSON, `"capacityPerMinute": 60, "enabled": true`, `"capacityPerMinute": 60`, 1)},
		{name: "unknown field", json: strings.Replace(validSchematicJSON, `"enabled": true`, `"enabled": true, "extra": 1`, 1)},
		{
			name: "null block array",
			json: `{"schemaVersion":"1.0","grid":{"columns":128,"rows":128,"coordinateSystem":"zero-based"},"blocks":null,"connections":[]}`,
		},
		{
			name: "duplicate block id",
			json: strings.Replace(
				validSchematicJSON,
				`  }],
  "connections"`,
				`  }, {
    "id": "source",
    "name": "Duplicate",
    "position": {"column": 2, "row": 2},
    "config": {"capacityPerMinute": 60, "enabled": true, "parts": []}
  }],
  "connections"`,
				1,
			),
		},
		{name: "negative capacity", json: strings.Replace(validSchematicJSON, `"capacityPerMinute": 60`, `"capacityPerMinute": -1`, 1)},
		{name: "unknown part type", json: strings.Replace(validSchematicJSON, `"parts": []`, `"parts": [{"type":"conveyor"}]`, 1)},
		{name: "valid multiple parts", json: strings.Replace(validSchematicJSON, `"parts": []`, `"parts": [{"type":"source","item":"metal-blank","quantityPerCycle":3,"intervalTicks":8},{"type":"processor","inputItem":"metal-blank","outputItem":"widget","processingTicks":5,"scrapPercent":0}]`, 1), ok: true},
		{name: "duplicate part type", json: strings.Replace(validSchematicJSON, `"parts": []`, `"parts": [{"type":"sink","item":"widget","quantityPerCycle":1},{"type":"sink","item":"widget","quantityPerCycle":2}]`, 1)},
		{name: "invalid buffer stock", json: strings.Replace(validSchematicJSON, `"parts": []`, `"parts": [{"type":"buffer","item":"widget","capacity":2,"initialStock":3}]`, 1)},
		{name: "processor cannot transform an item into itself", json: strings.Replace(validSchematicJSON, `"parts": []`, `"parts": [{"type":"processor","inputItem":"ore","outputItem":"ore","processingTicks":1,"scrapPercent":0}]`, 1)},
		{name: "zero connection delay", json: strings.Replace(validSchematicJSON, `"connections": []`, `"connections": [{"id":"wire-1","from":"source","to":"source","delayTicks":0}]`, 1)},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var model Schematic
			fieldsErr := ValidateSchematicFields([]byte(test.json))
			decodeErr := DecodeStrict([]byte(test.json), &model)
			var validationErr error
			if fieldsErr == nil && decodeErr == nil {
				validationErr = ValidateSchematic(model)
			}
			valid := fieldsErr == nil && decodeErr == nil && validationErr == nil
			if valid != test.ok {
				t.Fatalf("valid = %v, want %v (fields=%v decode=%v validation=%v)",
					valid, test.ok, fieldsErr, decodeErr, validationErr)
			}
		})
	}
}

func TestConnectionDelayIsParsed(t *testing.T) {
	input := strings.Replace(
		validSchematicJSON,
		`  }],
  "connections": []`,
		`  }, {
    "id": "destination",
    "name": "Destination",
    "position": {"column": 2, "row": 2},
    "config": {"capacityPerMinute": 60, "enabled": true, "parts": []}
  }],
  "connections": [{"id":"wire-1","from":"source","to":"destination","delayTicks":2}]`,
		1,
	)
	var model Schematic
	if err := ValidateSchematicFields([]byte(input)); err != nil {
		t.Fatalf("validate legacy connection fields: %v", err)
	}
	if err := DecodeStrict([]byte(input), &model); err != nil {
		t.Fatalf("decode legacy connection: %v", err)
	}
	if err := ValidateSchematic(model); err != nil {
		t.Fatalf("validate legacy connection: %v", err)
	}
	if model.Connections[0].DelayTicks != 2 {
		t.Fatalf("delay = %d, want 2", model.Connections[0].DelayTicks)
	}
}

func TestLegacyConnectionDelayDefaultsToOneTick(t *testing.T) {
	input := strings.Replace(
		validSchematicJSON,
		`  }],
  "connections": []`,
		`  }, {
    "id": "destination",
    "name": "Destination",
    "position": {"column": 2, "row": 2},
    "config": {"capacityPerMinute": 60, "enabled": true, "parts": []}
  }],
  "connections": [{"id":"wire-1","from":"source","to":"destination"}]`,
		1,
	)
	var model Schematic
	if err := ValidateSchematicFields([]byte(input)); err != nil {
		t.Fatalf("validate legacy connection fields: %v", err)
	}
	if err := DecodeStrict([]byte(input), &model); err != nil {
		t.Fatalf("decode legacy connection: %v", err)
	}
	if err := ValidateSchematic(model); err != nil {
		t.Fatalf("validate legacy connection: %v", err)
	}
	if model.Connections[0].DelayTicks != 1 {
		t.Fatalf("legacy delay = %d, want 1", model.Connections[0].DelayTicks)
	}
}
