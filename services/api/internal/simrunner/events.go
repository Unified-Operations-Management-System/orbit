package simrunner

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simdomain"
)

func ParseEventStream(data []byte) ([]json.RawMessage, error) {
	events := make([]json.RawMessage, 0)
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 4096), MaxOutputBytes)
	var previousSequence int64 = -1
	var previousTime int64
	lineNumber := 0
	// run_summary (U8): at most one record, and it must be the final
	// non-empty line of the stream. It is not required here: demo
	// streams (synthesized in Go) carry none, and presence in a real
	// CLI stream is pinned by the C++ golden test.
	sawRunSummary := false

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
		if !simdomain.HasExactKeys(record, "seq", "time", "type", "payload") {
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
		if sequence > simdomain.MaxSafeInteger || eventTime < -simdomain.MaxSafeInteger || eventTime > simdomain.MaxSafeInteger {
			return nil, fmt.Errorf("event metadata exceeds the safe integer range on line %d", lineNumber)
		}
		if sequence <= previousSequence {
			return nil, fmt.Errorf("event sequence is not increasing on line %d", lineNumber)
		}
		if len(events) > 0 && eventTime < previousTime {
			return nil, fmt.Errorf("event time is decreasing on line %d", lineNumber)
		}
		if err := simdomain.ValidateEventPayload(eventType, record["payload"]); err != nil {
			return nil, fmt.Errorf("invalid event payload on line %d: %w", lineNumber, err)
		}
		if eventType == "run_summary" {
			if sawRunSummary {
				return nil, fmt.Errorf("duplicate run_summary record on line %d", lineNumber)
			}
			sawRunSummary = true
		} else if sawRunSummary {
			return nil, fmt.Errorf("run_summary record on line %d is not the final event", lineNumber)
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
