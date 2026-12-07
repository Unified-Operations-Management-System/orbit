package simrunner

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sort"
	"strings"
	"time"
)

const (
	MaxRequestBytes = 1 << 20
	MaxOutputBytes  = 1 << 20
	MaxErrorBytes   = 16 << 10
	MaxSafeInteger  = int64(1<<53 - 1)
	DefaultTimeout  = 120 * time.Second
)

type Runner struct {
	Binary  string
	Timeout time.Duration
}

type schematic struct {
	SchemaVersion string       `json:"schemaVersion"`
	Grid          grid         `json:"grid"`
	Blocks        []block      `json:"blocks"`
	Connections   []connection `json:"connections"`
}

type grid struct {
	Columns          int    `json:"columns"`
	Rows             int    `json:"rows"`
	CoordinateSystem string `json:"coordinateSystem"`
}

type block struct {
	ID       string      `json:"id"`
	Name     string      `json:"name"`
	Position position    `json:"position"`
	Config   blockConfig `json:"config"`
}

type position struct {
	Column int `json:"column"`
	Row    int `json:"row"`
}

type blockConfig struct {
	CapacityPerMinute float64           `json:"capacityPerMinute"`
	Enabled           bool              `json:"enabled"`
	Parts             []json.RawMessage `json:"parts,omitempty"`
}

type connection struct {
	ID         string `json:"id"`
	From       string `json:"from"`
	To         string `json:"to"`
	DelayTicks int64  `json:"delayTicks,omitempty"`
}

func (r *Runner) timeout() time.Duration {
	if r.Timeout > 0 {
		return r.Timeout
	}
	return DefaultTimeout
}

func (r *Runner) ValidateAndEncode(rawSchematic json.RawMessage) (schematic, []byte, error) {
	if len(rawSchematic) == 0 || bytes.Equal(bytes.TrimSpace(rawSchematic), []byte("null")) {
		return schematic{}, nil, errors.New("Request must include a schematic.")
	}
	if err := validateSchematicFields(rawSchematic); err != nil {
		return schematic{}, nil, err
	}
	var model schematic
	if err := decodeStrict(rawSchematic, &model); err != nil {
		return schematic{}, nil, errors.New("Schematic does not match the supported format.")
	}
	if err := validateSchematic(&model); err != nil {
		return schematic{}, nil, err
	}
	payload, err := json.Marshal(model)
	if err != nil {
		return schematic{}, nil, errors.New("Unable to encode schematic for simulator.")
	}
	return model, payload, nil
}

func decodeStrict(data []byte, target any) error {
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

func validateSchematicFields(data []byte) error {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil ||
		!hasExactKeys(root, "schemaVersion", "grid", "blocks", "connections") {
		return errors.New("Schematic does not match the supported format.")
	}
	var rawGrid map[string]json.RawMessage
	if err := json.Unmarshal(root["grid"], &rawGrid); err != nil ||
		!hasExactKeys(rawGrid, "columns", "rows", "coordinateSystem") {
		return errors.New("Schematic does not match the supported format.")
	}
	var blocks []json.RawMessage
	if err := json.Unmarshal(root["blocks"], &blocks); err != nil || blocks == nil {
		return errors.New("Schematic does not match the supported format.")
	}
	for _, rawBlock := range blocks {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(rawBlock, &fields); err != nil ||
			!hasExactKeys(fields, "id", "name", "position", "config") {
			return errors.New("Schematic does not match the supported format.")
		}
		var rawPosition map[string]json.RawMessage
		if err := json.Unmarshal(fields["position"], &rawPosition); err != nil ||
			!hasExactKeys(rawPosition, "column", "row") {
			return errors.New("Schematic does not match the supported format.")
		}
		var rawConfig map[string]json.RawMessage
		if err := json.Unmarshal(fields["config"], &rawConfig); err != nil ||
			(!hasExactKeys(rawConfig, "capacityPerMinute", "enabled") &&
				!hasExactKeys(rawConfig, "capacityPerMinute", "enabled", "parts")) {
			return errors.New("Schematic does not match the supported format.")
		}
		if rawParts, hasParts := rawConfig["parts"]; hasParts {
			var parts []json.RawMessage
			if err := json.Unmarshal(rawParts, &parts); err != nil || parts == nil {
				return errors.New("Schematic does not match the supported format.")
			}
			seenParts := make(map[string]struct{}, len(parts))
			for _, rawPart := range parts {
				partType, err := validateFactoryPart(rawPart)
				if err != nil {
					return err
				}
				if _, exists := seenParts[partType]; exists {
					return errors.New("Block part types must be unique.")
				}
				seenParts[partType] = struct{}{}
			}
		}
	}
	var connections []json.RawMessage
	if err := json.Unmarshal(root["connections"], &connections); err != nil || connections == nil {
		return errors.New("Schematic does not match the supported format.")
	}
	for _, rawConnection := range connections {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(rawConnection, &fields); err != nil ||
			(!hasExactKeys(fields, "id", "from", "to") &&
				!hasExactKeys(fields, "id", "from", "to", "delayTicks")) {
			return errors.New("Schematic does not match the supported format.")
		}
		if rawDelay, hasDelay := fields["delayTicks"]; hasDelay {
			var delay int64
			if json.Unmarshal(rawDelay, &delay) != nil || delay < 1 || delay > MaxSafeInteger {
				return errors.New("Connection delayTicks must be a positive safe integer.")
			}
		}
	}
	return nil
}

func validateFactoryPart(raw json.RawMessage) (string, error) {
	var part map[string]json.RawMessage
	if err := json.Unmarshal(raw, &part); err != nil {
		return "", errors.New("Schematic does not match the supported format.")
	}
	var partType string
	if err := json.Unmarshal(part["type"], &partType); err != nil {
		return "", errors.New("Part type must be a string.")
	}
	var stringFields []string
	var integerFields []string
	switch partType {
	case "source":
		if !hasExactKeys(part, "type", "item", "quantityPerCycle", "intervalTicks") {
			return "", errors.New("Schematic does not match the supported format.")
		}
		stringFields = []string{"item"}
		integerFields = []string{"quantityPerCycle", "intervalTicks"}
	case "processor":
		if !hasExactKeys(part, "type", "inputItem", "outputItem", "processingTicks", "scrapPercent") {
			return "", errors.New("Schematic does not match the supported format.")
		}
		stringFields = []string{"inputItem", "outputItem"}
		integerFields = []string{"processingTicks"}
		var scrapPercent float64
		if json.Unmarshal(part["scrapPercent"], &scrapPercent) != nil ||
			scrapPercent < 0 || scrapPercent > 100 {
			return "", errors.New("Processor scrapPercent must be between 0 and 100.")
		}
	case "buffer":
		if !hasExactKeys(part, "type", "item", "capacity", "initialStock") {
			return "", errors.New("Schematic does not match the supported format.")
		}
		stringFields = []string{"item"}
		integerFields = []string{"capacity", "initialStock"}
	case "sink":
		if !hasExactKeys(part, "type", "item", "quantityPerCycle") {
			return "", errors.New("Schematic does not match the supported format.")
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
			return "", errors.New("Buffer initialStock cannot exceed capacity.")
		}
	}
	return partType, nil
}

func validateSchematic(model *schematic) error {
	if model.SchemaVersion != "1.0" {
		return errors.New("Schematic schemaVersion must be 1.0.")
	}
	if model.Grid.Columns != 128 || model.Grid.Rows != 128 || model.Grid.CoordinateSystem != "zero-based" {
		return errors.New("Schematic grid must be 128 by 128 with zero-based coordinates.")
	}
	blockIDs := make(map[string]struct{}, len(model.Blocks))
	occupied := make(map[position]struct{}, len(model.Blocks))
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

type cappedBuffer struct {
	buffer   bytes.Buffer
	limit    int
	exceeded bool
	onLimit  func()
}

func (b *cappedBuffer) Write(data []byte) (int, error) {
	remaining := b.limit - b.buffer.Len()
	if remaining <= 0 {
		b.exceeded = true
		if b.onLimit != nil {
			b.onLimit()
		}
		return len(data), nil
	}
	if len(data) > remaining {
		_, _ = b.buffer.Write(data[:remaining])
		b.exceeded = true
		if b.onLimit != nil {
			b.onLimit()
		}
		return len(data), nil
	}
	return b.buffer.Write(data)
}

func (r *Runner) Execute(parent context.Context, payload []byte) ([]json.RawMessage, string, error) {
	ctx, cancel := context.WithTimeout(parent, r.timeout())
	defer cancel()
	cmd := exec.CommandContext(ctx, r.Binary, "--layout-stdin")
	cmd.Stdin = bytes.NewReader(payload)
	output := &cappedBuffer{limit: MaxOutputBytes, onLimit: cancel}
	stderr := &cappedBuffer{limit: MaxErrorBytes}
	cmd.Stdout = output
	cmd.Stderr = stderr
	err := cmd.Run()
	errorOutput := strings.TrimSpace(stderr.buffer.String())
	if output.exceeded {
		return nil, errorOutput, errors.New("simulator output exceeded the 1 MB limit")
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, errorOutput, errors.New("simulator CLI exceeded the 120 second run limit")
	}
	if err != nil {
		return nil, errorOutput, err
	}
	events, err := ParseEventStream(output.buffer.Bytes())
	if err != nil {
		return nil, errorOutput, err
	}
	return events, errorOutput, nil
}

func (r *Runner) ExecuteVerification(parent context.Context, payload []byte) (string, string, error) {
	ctx, cancel := context.WithTimeout(parent, r.timeout())
	defer cancel()
	cmd := exec.CommandContext(ctx, r.Binary, "--verify", "--layout-stdin")
	cmd.Stdin = bytes.NewReader(payload)
	output := &cappedBuffer{limit: MaxOutputBytes, onLimit: cancel}
	stderr := &cappedBuffer{limit: MaxErrorBytes}
	cmd.Stdout = output
	cmd.Stderr = stderr
	err := cmd.Run()
	errorOutput := strings.TrimSpace(stderr.buffer.String())
	if output.exceeded {
		return "", errorOutput, errors.New("verification output exceeded the 1 MB limit")
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return "", errorOutput, errors.New("verifier CLI exceeded the 120 second verification limit")
	}
	if err != nil {
		return "", errorOutput, err
	}
	return strings.TrimSpace(output.buffer.String()), errorOutput, nil
}

var eventPayloadKeys = map[string]map[string]string{
	"order_released":   {"order": "string", "product": "string", "quantity": "integer"},
	"order_completed":  {"order": "string", "quantity": "integer", "late": "boolean"},
	"order_cancelled":  {"order": "string"},
	"job_created":      {"job": "string", "order": "string", "quantity": "integer"},
	"job_moved":        {"job": "string", "from": "string", "to": "string"},
	"step_started":     {"job": "string", "step": "string", "resource": "string"},
	"step_finished":    {"job": "string", "step": "string", "resource": "string", "good": "integer", "scrap": "integer"},
	"step_interrupted": {"id": "string", "step": "string", "resource": "string"},
	"resource_failed":  {"resource": "string"},
	"resource_repaired": {"resource": "string"},
	"resource_shift":   {"resource": "string", "on_shift": "boolean"},
	"stock_changed":    {"buffer": "string", "item": "string", "delta": "integer", "level": "integer"},
	"stock_out":        {"buffer": "string", "item": "string", "shortfall": "integer"},
}

type simulationEvent struct {
	Sequence int64 `json:"seq"`
	Time     int64 `json:"time"`
	Type     string `json:"type"`
	Payload  any   `json:"payload"`
}

func GenerateDemoEvents(model schematic) ([]json.RawMessage, error) {
	blocks := make([]block, 0, len(model.Blocks))
	for _, item := range model.Blocks {
		if item.Config.Enabled {
			blocks = append(blocks, item)
		}
	}
	sort.Slice(blocks, func(i, j int) bool {
		if blocks[i].Position.Row != blocks[j].Position.Row {
			return blocks[i].Position.Row < blocks[j].Position.Row
		}
		if blocks[i].Position.Column != blocks[j].Position.Column {
			return blocks[i].Position.Column < blocks[j].Position.Column
		}
		return blocks[i].ID < blocks[j].ID
	})
	resources := make([]string, 0, len(blocks))
	for _, item := range blocks {
		resources = append(resources, item.Name)
	}
	if len(resources) == 0 {
		resources = []string{"Cutter", "Assembler", "Packer"}
	} else if len(resources) > 3 {
		resources = resources[:3]
	}
	resourceBlocks := make([]block, 0, len(resources))
	if len(blocks) > 0 {
		limit := len(blocks)
		if limit > 3 {
			limit = 3
		}
		resourceBlocks = append(resourceBlocks, blocks[:limit]...)
	}
	product := "widget"
	var quantity int64 = 3
	for _, item := range blocks {
		found := false
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "source" {
				continue
			}
			var source struct {
				Item             string `json:"item"`
				QuantityPerCycle int64  `json:"quantityPerCycle"`
			}
			if err := json.Unmarshal(rawPart, &source); err != nil {
				continue
			}
			if source.Item == "" || source.QuantityPerCycle <= 0 {
				continue
			}
			product = source.Item
			quantity = source.QuantityPerCycle
			found = true
			break
		}
		if found {
			break
		}
	}
	durations := make([]int64, len(resourceBlocks))
	for index, item := range resourceBlocks {
		durations[index] = 5
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "processor" {
				continue
			}
			var processor struct {
				ProcessingTicks int64 `json:"processingTicks"`
			}
			if err := json.Unmarshal(rawPart, &processor); err != nil {
				continue
			}
			if processor.ProcessingTicks > 0 {
				durations[index] = processor.ProcessingTicks
			}
			break
		}
	}
	travelFor := func(fromID, toID string) int64 {
		for _, conn := range model.Connections {
			if (conn.From == fromID && conn.To == toID) ||
				(conn.From == toID && conn.To == fromID) {
				if conn.DelayTicks <= 0 {
					return 1
				}
				return conn.DelayTicks
			}
		}
		return 2
	}
	type bufferInfo struct {
		buffer string
		item   string
	}
	var buffers []bufferInfo
	for _, item := range blocks {
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err != nil || header.Type != "buffer" {
				continue
			}
			var buf struct {
				Item string `json:"item"`
			}
			if err := json.Unmarshal(rawPart, &buf); err != nil || buf.Item == "" {
				continue
			}
			buffers = append(buffers, bufferInfo{buffer: item.Name, item: buf.Item})
			break
		}
	}
	initialBuffer, initialItem := "raw-materials", "metal-blank"
	finalBuffer, finalItem := "finished-goods", "widget"
	if len(buffers) > 0 {
		initialBuffer, initialItem = buffers[0].buffer, buffers[0].item
		finalBuffer, finalItem = buffers[len(buffers)-1].buffer, buffers[len(buffers)-1].item
	}
	records := make([]simulationEvent, 0, 5+len(resources)*3)
	appendEvent := func(eventTime int64, eventType string, payload any) {
		records = append(records, simulationEvent{
			Sequence: int64(len(records)),
			Time:     eventTime,
			Type:     eventType,
			Payload:  payload,
		})
	}
	appendEvent(0, "order_released", map[string]any{
		"order": "order-001", "product": product, "quantity": quantity,
	})
	appendEvent(0, "job_created", map[string]any{
		"job": "job-001", "order": "order-001", "quantity": quantity,
	})
	appendEvent(0, "stock_changed", map[string]any{
		"buffer": initialBuffer, "item": initialItem, "delta": -quantity, "level": 7,
	})
	currentTime := int64(2)
	for index, resource := range resources {
		var duration int64 = 5
		if index < len(durations) {
			duration = durations[index]
		}
		step := fmt.Sprintf("Process %d", index+1)
		startTime := currentTime
		finishTime := startTime + duration
		appendEvent(startTime, "step_started", map[string]any{
			"job": "job-001", "step": step, "resource": resource,
		})
		appendEvent(finishTime, "step_finished", map[string]any{
			"job": "job-001", "step": step, "resource": resource, "good": quantity, "scrap": 0,
		})
		if index+1 < len(resources) {
			moveTime := finishTime + 1
			appendEvent(moveTime, "job_moved", map[string]any{
				"job": "job-001", "from": resource, "to": resources[index+1],
			})
			var travel int64 = 2
			if index+1 < len(resourceBlocks) && index < len(resourceBlocks) {
				travel = travelFor(resourceBlocks[index].ID, resourceBlocks[index+1].ID)
			}
			currentTime = moveTime + travel
		} else {
			currentTime = finishTime
		}
	}
	endTime := currentTime
	appendEvent(endTime+1, "stock_changed", map[string]any{
		"buffer": finalBuffer, "item": finalItem, "delta": quantity, "level": quantity,
	})
	appendEvent(endTime+2, "order_completed", map[string]any{
		"order": "order-001", "quantity": quantity, "late": false,
	})
	events := make([]json.RawMessage, 0, len(records))
	for _, record := range records {
		encoded, err := json.Marshal(record)
		if err != nil {
			return nil, fmt.Errorf("encode demo event: %w", err)
		}
		events = append(events, encoded)
	}
	return events, nil
}

func ParseEventStream(data []byte) ([]json.RawMessage, error) {
	events := make([]json.RawMessage, 0)
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 4096), MaxOutputBytes)
	var previousSequence int64 = -1
	var previousTime int64
	lineNumber := 0
	for scanner.Scan() {
		lineNumber++
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var record map[string]json.RawMessage
		if err := json.Unmarshal(line, &record); err != nil {
			return nil, fmt.Errorf("invalid NDJSON on line %d", lineNumber)
		}
		if !hasExactKeys(record, "seq", "time", "type", "payload") {
			return nil, fmt.Errorf("invalid event envelope on line %d", lineNumber)
		}
		var sequence int64
		var eventTime int64
		var eventType string
		if json.Unmarshal(record["seq"], &sequence) != nil || sequence < 0 ||
			json.Unmarshal(record["time"], &eventTime) != nil ||
			json.Unmarshal(record["type"], &eventType) != nil {
			return nil, fmt.Errorf("invalid event metadata on line %d", lineNumber)
		}
		if sequence > MaxSafeInteger || eventTime < -MaxSafeInteger || eventTime > MaxSafeInteger {
			return nil, fmt.Errorf("event metadata exceeds the safe integer range on line %d", lineNumber)
		}
		if sequence <= previousSequence {
			return nil, fmt.Errorf("event sequence is not increasing on line %d", lineNumber)
		}
		if len(events) > 0 && eventTime < previousTime {
			return nil, fmt.Errorf("event time is decreasing on line %d", lineNumber)
		}
		if err := validateEventPayload(eventType, record["payload"]); err != nil {
			return nil, fmt.Errorf("invalid event payload on line %d: %w", lineNumber, err)
		}
		previousSequence = sequence
		previousTime = eventTime
		events = append(events, append(json.RawMessage(nil), line...))
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("unable to read event stream: %w", err)
	}
	return events, nil
}

func validateEventPayload(eventType string, raw json.RawMessage) error {
	expected, exists := eventPayloadKeys[eventType]
	if !exists {
		return fmt.Errorf("unknown event type %q", eventType)
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(raw, &payload); err != nil || !hasExactMapKeys(payload, expected) {
		return errors.New("payload keys do not match event type")
	}
	for key, kind := range expected {
		switch kind {
		case "string":
			var value string
			if json.Unmarshal(payload[key], &value) != nil || value == "" {
				return fmt.Errorf("%s must be a non-empty string", key)
			}
		case "integer":
			var value int64
			if json.Unmarshal(payload[key], &value) != nil ||
				value < -MaxSafeInteger || value > MaxSafeInteger {
				return fmt.Errorf("%s must be a safe integer", key)
			}
		case "boolean":
			var value bool
			if json.Unmarshal(payload[key], &value) != nil {
				return fmt.Errorf("%s must be a boolean", key)
			}
		}
	}
	return nil
}

func hasExactKeys(value map[string]json.RawMessage, keys ...string) bool {
	if len(value) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, exists := value[key]; !exists {
			return false
		}
	}
	return true
}

func hasExactMapKeys(value map[string]json.RawMessage, expected map[string]string) bool {
	if len(value) != len(expected) {
		return false
	}
	for key := range expected {
		if _, exists := value[key]; !exists {
			return false
		}
	}
	return true
}

func SimulatorError(stderr string, err error) string {
	if stderr != "" {
		return stderr
	}
	return err.Error()
}
