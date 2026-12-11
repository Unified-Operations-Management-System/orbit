package simdomain

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

var eventPayloadKeys = map[string]map[string]string{
	"order_released":    {"order": "string", "product": "string", "quantity": "integer"},
	"order_completed":   {"order": "string", "quantity": "integer", "late": "boolean"},
	"order_cancelled":   {"order": "string"},
	"job_created":       {"job": "string", "order": "string", "quantity": "integer"},
	"job_moved":         {"job": "string", "from": "string", "to": "string"},
	"step_started":      {"job": "string", "step": "string", "resource": "string"},
	"step_finished":     {"job": "string", "step": "string", "resource": "string", "good": "integer", "scrap": "integer"},
	"step_interrupted":  {"id": "string", "step": "string", "resource": "string"},
	"resource_failed":   {"resource": "string"},
	"resource_repaired": {"resource": "string"},
	"resource_shift":    {"resource": "string", "on_shift": "boolean"},
	"stock_changed":     {"buffer": "string", "item": "string", "delta": "integer", "level": "integer"},
	"stock_out":         {"buffer": "string", "item": "string", "shortfall": "integer"},
	"day_snapshot":      {"buffers": "buffer_array", "resources": "resource_array", "jobs": "job_array"},
	"run_summary":       {"kpis": "kpis_object", "meta": "meta_object"},
}

func ValidateEventPayload(eventType string, raw json.RawMessage) error {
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
		case "buffer_array":
			if err := validateSnapshotBuffers(payload[key]); err != nil {
				return err
			}
		case "resource_array":
			if err := validateSnapshotResources(payload[key]); err != nil {
				return err
			}
		case "job_array":
			if err := validateSnapshotJobs(payload[key]); err != nil {
				return err
			}
		case "kpis_object":
			if err := validateRunSummaryKpis(payload[key]); err != nil {
				return err
			}
		case "meta_object":
			if err := validateRunSummaryMeta(payload[key]); err != nil {
				return err
			}
		}
	}
	return nil
}

// The day_snapshot composite kinds validate nested arrays strictly: exact
// entry keys, non-empty strings, safe-integer non-negative quantities,
// the resource status enum, and current_job always present as a
// non-empty string or JSON null. Any violation is a stream contract
// error (parse failure -> 500), never passed through to clients.
func validateSnapshotBuffers(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("buffers must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "buffer", "item", "quantity") {
			return errors.New("buffer entries must have exactly buffer, item, and quantity")
		}
		if _, ok := eventString(fields["buffer"]); !ok {
			return errors.New("buffer must be a non-empty string")
		}
		if _, ok := eventString(fields["item"]); !ok {
			return errors.New("item must be a non-empty string")
		}
		if _, ok := eventNonNegativeInteger(fields["quantity"]); !ok {
			return errors.New("buffer quantity must be a non-negative safe integer")
		}
	}
	return nil
}

func validateSnapshotResources(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("resources must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "resource", "status", "current_job") {
			return errors.New("resource entries must have exactly resource, status, and current_job")
		}
		if _, ok := eventString(fields["resource"]); !ok {
			return errors.New("resource must be a non-empty string")
		}
		status, ok := eventString(fields["status"])
		if !ok {
			return errors.New("status must be a non-empty string")
		}
		switch status {
		case "idle", "busy", "down", "off_shift":
		default:
			return fmt.Errorf("resource status %q is not supported", status)
		}
		currentJob := bytes.TrimSpace(fields["current_job"])
		if !bytes.Equal(currentJob, []byte("null")) {
			if _, ok := eventString(fields["current_job"]); !ok {
				return errors.New("current_job must be a non-empty string or null")
			}
		}
	}
	return nil
}

func validateSnapshotJobs(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("jobs must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "job", "order", "next_step", "location", "quantity") {
			return errors.New("job entries must have exactly job, order, next_step, location, and quantity")
		}
		for _, key := range []string{"job", "location"} {
			if _, ok := eventString(fields[key]); !ok {
				return fmt.Errorf("%s must be a non-empty string", key)
			}
		}
		// order and next_step are strings but may be empty: push-source
		// jobs in the real CLI snapshot carry "" for both.
		for _, key := range []string{"order", "next_step"} {
			if !eventStringAllowEmpty(fields[key]) {
				return fmt.Errorf("%s must be a string", key)
			}
		}
		if _, ok := eventNonNegativeInteger(fields["quantity"]); !ok {
			return errors.New("job quantity must be a non-negative safe integer")
		}
	}
	return nil
}

// The run_summary composite kinds validate the trailing summary record
// strictly (exact keys at every level): kpis is the C++-computed
// kpi_report windowed [warmupDays, horizonDays]; meta carries the run
// seed/horizon/warmup, the count of processed simulation log records
// (excluding snapshots and the summary itself), the 16-hex model and
// scenario hashes, and the library version. Any violation is a stream
// contract error (parse failure -> 500), never passed through.
func validateRunSummaryKpis(raw json.RawMessage) error {
	fields, err := decodeEventObject(raw)
	if err != nil || !HasExactKeys(fields, "windowStart", "windowEnd", "products", "resources", "buffers", "meanWip", "ordersCompleted", "ordersLate", "stockoutEvents") {
		return errors.New("kpis must have exactly windowStart, windowEnd, products, resources, buffers, meanWip, ordersCompleted, ordersLate, and stockoutEvents")
	}
	windowStart, okStart := eventNonNegativeInteger(fields["windowStart"])
	windowEnd, okEnd := eventNonNegativeInteger(fields["windowEnd"])
	if !okStart || !okEnd || windowEnd < windowStart {
		return errors.New("kpis window must satisfy 0 <= windowStart <= windowEnd")
	}
	if _, ok := eventNonNegativeNumber(fields["meanWip"]); !ok {
		return errors.New("meanWip must be a non-negative number")
	}
	for _, key := range []string{"ordersCompleted", "ordersLate", "stockoutEvents"} {
		if _, ok := eventNonNegativeInteger(fields[key]); !ok {
			return fmt.Errorf("%s must be a non-negative safe integer", key)
		}
	}
	if err := validateSummaryProducts(fields["products"]); err != nil {
		return err
	}
	if err := validateSummaryResources(fields["resources"]); err != nil {
		return err
	}
	return validateSummaryBuffers(fields["buffers"])
}

func validateSummaryProducts(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("products must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "product", "completed", "throughputPerTick", "meanCycleTime", "p95CycleTime") {
			return errors.New("product entries must have exactly product, completed, throughputPerTick, meanCycleTime, and p95CycleTime")
		}
		if _, ok := eventString(fields["product"]); !ok {
			return errors.New("product must be a non-empty string")
		}
		if _, ok := eventNonNegativeInteger(fields["completed"]); !ok {
			return errors.New("product completed must be a non-negative safe integer")
		}
		for _, key := range []string{"throughputPerTick", "meanCycleTime", "p95CycleTime"} {
			if _, ok := eventNonNegativeNumber(fields[key]); !ok {
				return fmt.Errorf("%s must be a non-negative number", key)
			}
		}
	}
	return nil
}

func validateSummaryResources(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("resources must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "resource", "utilization", "downtimeFraction", "jobsProcessed") {
			return errors.New("resource entries must have exactly resource, utilization, downtimeFraction, and jobsProcessed")
		}
		if _, ok := eventString(fields["resource"]); !ok {
			return errors.New("resource must be a non-empty string")
		}
		for _, key := range []string{"utilization", "downtimeFraction"} {
			value, ok := eventNonNegativeNumber(fields[key])
			if !ok || value > 1 {
				return fmt.Errorf("%s must be a number between 0 and 1", key)
			}
		}
		if _, ok := eventNonNegativeInteger(fields["jobsProcessed"]); !ok {
			return errors.New("resource jobsProcessed must be a non-negative safe integer")
		}
	}
	return nil
}

func validateSummaryBuffers(raw json.RawMessage) error {
	entries, err := decodeEventArray(raw)
	if err != nil {
		return errors.New("buffers must be an array")
	}
	for _, entry := range entries {
		fields, err := decodeEventObject(entry)
		if err != nil || !HasExactKeys(fields, "buffer", "meanLevel", "maxLevel", "meanWait") {
			return errors.New("buffer entries must have exactly buffer, meanLevel, maxLevel, and meanWait")
		}
		if _, ok := eventString(fields["buffer"]); !ok {
			return errors.New("buffer must be a non-empty string")
		}
		if _, ok := eventNonNegativeNumber(fields["meanLevel"]); !ok {
			return errors.New("buffer meanLevel must be a non-negative number")
		}
		if _, ok := eventNonNegativeInteger(fields["maxLevel"]); !ok {
			return errors.New("buffer maxLevel must be a non-negative safe integer")
		}
		if _, ok := eventNonNegativeNumber(fields["meanWait"]); !ok {
			return errors.New("buffer meanWait must be a non-negative number")
		}
	}
	return nil
}

func validateRunSummaryMeta(raw json.RawMessage) error {
	fields, err := decodeEventObject(raw)
	if err != nil || !HasExactKeys(fields, "seed", "horizonDays", "warmupDays", "eventsProcessed", "modelHash", "scenarioHash", "libraryVersion") {
		return errors.New("meta must have exactly seed, horizonDays, warmupDays, eventsProcessed, modelHash, scenarioHash, and libraryVersion")
	}
	if _, ok := eventNonNegativeInteger(fields["seed"]); !ok {
		return errors.New("seed must be a non-negative safe integer")
	}
	horizonDays, ok := eventNonNegativeInteger(fields["horizonDays"])
	if !ok || horizonDays < 1 {
		return errors.New("horizonDays must be a positive safe integer")
	}
	warmupDays, ok := eventNonNegativeInteger(fields["warmupDays"])
	if !ok || warmupDays >= horizonDays {
		return errors.New("warmupDays must satisfy 0 <= warmupDays < horizonDays")
	}
	if _, ok := eventNonNegativeInteger(fields["eventsProcessed"]); !ok {
		return errors.New("eventsProcessed must be a non-negative safe integer")
	}
	for _, key := range []string{"modelHash", "scenarioHash"} {
		value, ok := eventString(fields[key])
		if !ok || len(value) != 16 || !isLowerHex(value) {
			return fmt.Errorf("%s must be a 16-character lowercase hex hash", key)
		}
	}
	if _, ok := eventString(fields["libraryVersion"]); !ok {
		return errors.New("libraryVersion must be a non-empty string")
	}
	return nil
}

func isLowerHex(value string) bool {
	for _, character := range value {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return len(value) > 0
}

func decodeEventArray(raw json.RawMessage) ([]json.RawMessage, error) {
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

func decodeEventObject(raw json.RawMessage) (map[string]json.RawMessage, error) {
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

func eventString(raw json.RawMessage) (string, bool) {
	var value string
	if json.Unmarshal(raw, &value) != nil || value == "" {
		return "", false
	}
	return value, true
}

func eventStringAllowEmpty(raw json.RawMessage) bool {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return false
	}
	var value string
	return json.Unmarshal(raw, &value) == nil
}

func eventNonNegativeInteger(raw json.RawMessage) (int64, bool) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, false
	}
	var value int64
	if json.Unmarshal(raw, &value) != nil || value < 0 || value > MaxSafeInteger {
		return 0, false
	}
	return value, true
}

// eventNonNegativeNumber accepts any JSON number token (integer or
// fractional) that decodes to a finite non-negative float64. JSON
// itself rejects inf/nan literals, so a successful decode is finite.
func eventNonNegativeNumber(raw json.RawMessage) (float64, bool) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return 0, false
	}
	var value float64
	if json.Unmarshal(raw, &value) != nil || value < 0 {
		return 0, false
	}
	return value, true
}

func HasExactKeys(value map[string]json.RawMessage, keys ...string) bool {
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
