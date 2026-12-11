package simdomain

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
)

func DecodeStrict(data []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("expected exactly one JSON value")
	}
	return nil
}

func ValidateSchematicFields(data []byte) error {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil ||
		!HasExactKeys(root, "schemaVersion", "grid", "blocks", "connections") {
		return errors.New("invalid schematic object")
	}

	var rawGrid map[string]json.RawMessage
	if err := json.Unmarshal(root["grid"], &rawGrid); err != nil ||
		!HasExactKeys(rawGrid, "columns", "rows", "coordinateSystem") {
		return errors.New("invalid grid object")
	}

	var blocks []json.RawMessage
	if err := json.Unmarshal(root["blocks"], &blocks); err != nil || blocks == nil {
		return errors.New("invalid blocks array")
	}
	for _, rawBlock := range blocks {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(rawBlock, &fields); err != nil ||
			!HasExactKeys(fields, "id", "name", "position", "config") {
			return errors.New("invalid block object")
		}
		var rawPosition map[string]json.RawMessage
		if err := json.Unmarshal(fields["position"], &rawPosition); err != nil ||
			!HasExactKeys(rawPosition, "column", "row") {
			return errors.New("invalid block position")
		}
		var rawConfig map[string]json.RawMessage
		if err := json.Unmarshal(fields["config"], &rawConfig); err != nil ||
			(!HasExactKeys(rawConfig, "capacityPerMinute", "enabled") &&
				!HasExactKeys(rawConfig, "capacityPerMinute", "enabled", "parts")) {
			return errors.New("invalid block config")
		}
		if rawParts, hasParts := rawConfig["parts"]; hasParts {
			var parts []json.RawMessage
			if err := json.Unmarshal(rawParts, &parts); err != nil || parts == nil {
				return errors.New("invalid block parts array")
			}
			seenParts := make(map[string]struct{}, len(parts))
			for _, rawPart := range parts {
				partType, err := validateFactoryPart(rawPart)
				if err != nil {
					return err
				}
				if _, exists := seenParts[partType]; exists {
					return errors.New("block part types must be unique")
				}
				seenParts[partType] = struct{}{}
			}
		}
	}

	var connections []json.RawMessage
	if err := json.Unmarshal(root["connections"], &connections); err != nil || connections == nil {
		return errors.New("invalid connections array")
	}
	for _, rawConnection := range connections {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(rawConnection, &fields); err != nil ||
			(!HasExactKeys(fields, "id", "from", "to") &&
				!HasExactKeys(fields, "id", "from", "to", "delayTicks")) {
			return errors.New("invalid connection object")
		}
		if rawDelay, hasDelay := fields["delayTicks"]; hasDelay {
			var delay int64
			if json.Unmarshal(rawDelay, &delay) != nil || delay < 1 || delay > MaxSafeInteger {
				return errors.New("connection delayTicks must be a positive safe integer")
			}
		}
	}
	return nil
}

func validateFactoryPart(raw json.RawMessage) (string, error) {
	var part map[string]json.RawMessage
	if err := json.Unmarshal(raw, &part); err != nil {
		return "", errors.New("invalid part object")
	}
	var partType string
	if err := json.Unmarshal(part["type"], &partType); err != nil {
		return "", errors.New("part type must be a string")
	}

	var stringFields []string
	var integerFields []string
	switch partType {
	case "source":
		if !HasExactKeys(part, "type", "item", "quantityPerCycle", "intervalTicks") {
			return "", errors.New("invalid source part fields")
		}
		stringFields = []string{"item"}
		integerFields = []string{"quantityPerCycle", "intervalTicks"}
	case "processor":
		if !HasExactKeys(part, "type", "inputItem", "outputItem", "processingTicks", "scrapPercent") {
			return "", errors.New("invalid processor part fields")
		}
		stringFields = []string{"inputItem", "outputItem"}
		integerFields = []string{"processingTicks"}
		var scrapPercent float64
		if json.Unmarshal(part["scrapPercent"], &scrapPercent) != nil ||
			scrapPercent < 0 || scrapPercent > 100 {
			return "", errors.New("processor scrapPercent must be between 0 and 100")
		}
	case "buffer":
		if !HasExactKeys(part, "type", "item", "capacity", "initialStock") {
			return "", errors.New("invalid buffer part fields")
		}
		stringFields = []string{"item"}
		integerFields = []string{"capacity", "initialStock"}
	case "sink":
		if !HasExactKeys(part, "type", "item", "quantityPerCycle") {
			return "", errors.New("invalid sink part fields")
		}
		stringFields = []string{"item"}
		integerFields = []string{"quantityPerCycle"}
	default:
		return "", fmt.Errorf("unknown part type %q", partType)
	}

	for _, field := range stringFields {
		var value string
		if json.Unmarshal(part[field], &value) != nil || strings.TrimSpace(value) == "" {
			return "", fmt.Errorf("part %s must be a non-empty string", field)
		}
	}
	for _, field := range integerFields {
		var value int64
		if json.Unmarshal(part[field], &value) != nil || value < 0 || value > MaxSafeInteger {
			return "", fmt.Errorf("part %s must be a non-negative safe integer", field)
		}
		if field != "initialStock" && value == 0 {
			return "", fmt.Errorf("part %s must be greater than zero", field)
		}
	}
	if partType == "buffer" {
		var capacity, initialStock int64
		_ = json.Unmarshal(part["capacity"], &capacity)
		_ = json.Unmarshal(part["initialStock"], &initialStock)
		if initialStock > capacity {
			return "", errors.New("buffer initialStock cannot exceed capacity")
		}
	}
	if partType == "processor" {
		var inputItem, outputItem string
		_ = json.Unmarshal(part["inputItem"], &inputItem)
		_ = json.Unmarshal(part["outputItem"], &outputItem)
		if strings.TrimSpace(inputItem) == strings.TrimSpace(outputItem) {
			return "", errors.New("processor inputItem and outputItem must differ")
		}
	}
	return partType, nil
}

func ValidateSchematic(model Schematic) error {
	if model.SchemaVersion != "1.0" {
		return errors.New("Schematic schemaVersion must be 1.0.")
	}
	if model.Grid.Columns != 128 || model.Grid.Rows != 128 || model.Grid.CoordinateSystem != "zero-based" {
		return errors.New("Schematic grid must be 128 by 128 with zero-based coordinates.")
	}

	blockIDs := make(map[string]struct{}, len(model.Blocks))
	occupied := make(map[Position]struct{}, len(model.Blocks))
	for _, item := range model.Blocks {
		if item.ID == "" || item.Name == "" {
			return errors.New("Each block must have a non-empty id and name.")
		}
		if item.Position.Column < 0 || item.Position.Column > 127 ||
			item.Position.Row < 0 || item.Position.Row > 127 {
			return errors.New("Block positions must be integers between 0 and 127.")
		}
		if item.Config.CapacityPerMinute < 0 {
			return errors.New("Block capacityPerMinute must be non-negative.")
		}
		if _, exists := blockIDs[item.ID]; exists {
			return errors.New("Block IDs must be unique.")
		}
		if _, exists := occupied[item.Position]; exists {
			return errors.New("Only one block may occupy each grid cell.")
		}
		blockIDs[item.ID] = struct{}{}
		occupied[item.Position] = struct{}{}
	}

	connectionIDs := make(map[string]struct{}, len(model.Connections))
	connectedPairs := make(map[string]struct{}, len(model.Connections))
	for index := range model.Connections {
		item := &model.Connections[index]
		if item.DelayTicks == 0 {
			item.DelayTicks = 1
		}
		if item.DelayTicks < 1 || item.DelayTicks > MaxSafeInteger {
			return errors.New("Connection delayTicks must be a positive safe integer.")
		}
		if item.ID == "" {
			return errors.New("Each connection must have a non-empty id.")
		}
		if _, exists := connectionIDs[item.ID]; exists {
			return errors.New("Connection IDs must be unique.")
		}
		if item.From == "" || item.To == "" || item.From == item.To {
			return errors.New("Connections must have two distinct block endpoints.")
		}
		if _, exists := blockIDs[item.From]; !exists {
			return errors.New("Connection references an unknown source block.")
		}
		if _, exists := blockIDs[item.To]; !exists {
			return errors.New("Connection references an unknown destination block.")
		}

		endpoints := []string{item.From, item.To}
		sort.Strings(endpoints)
		pair := endpoints[0] + "\n" + endpoints[1]
		if _, exists := connectedPairs[pair]; exists {
			return errors.New("Duplicate connections between the same blocks are not allowed.")
		}
		connectionIDs[item.ID] = struct{}{}
		connectedPairs[pair] = struct{}{}
	}
	return nil
}
