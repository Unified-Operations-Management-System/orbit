package simrunner

import (
	"strings"
	"testing"
)

func TestParseEventStream(t *testing.T) {
	input := strings.Join([]string{
		`{"seq":0,"time":0,"type":"order_released","payload":{"order":"o-1","product":"i-1","quantity":2}}`,
		"",
		`{"seq":1,"time":3,"type":"stock_out","payload":{"buffer":"b-1","item":"i-1","shortfall":1}}`,
	}, "\n")
	events, err := ParseEventStream([]byte(input))
	if err != nil {
		t.Fatalf("parse event stream: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("got %d events, want 2", len(events))
	}

	invalid := []string{
		`{"seq":0,"time":0,"type":"unknown","payload":{}}`,
		`{"seq":1,"time":0,"type":"order_cancelled","payload":{"order":"o-1"}}` + "\n" +
			`{"seq":1,"time":0,"type":"order_cancelled","payload":{"order":"o-1"}}`,
		`{"seq":0,"time":2,"type":"order_cancelled","payload":{"order":"o-1"}}` + "\n" +
			`{"seq":1,"time":1,"type":"order_cancelled","payload":{"order":"o-2"}}`,
		`{"seq":0,"time":0,"type":"order_cancelled","payload":{"order":"o-1","extra":true}}`,
		`{"seq":0,"time":0,"type":"order_cancelled","payload":{"order":"o-1"},"extra":true}`,
	}
	for _, record := range invalid {
		if _, err := ParseEventStream([]byte(record)); err == nil {
			t.Errorf("ParseEventStream(%q) succeeded, want error", record)
		}
	}
}

func TestU8DaySnapshotPayloadValidation(t *testing.T) {
	valid := `{"seq":0,"time":1,"type":"day_snapshot","payload":` +
		`{"buffers":[{"buffer":"b1","item":"plate","quantity":3}],` +
		`"resources":[{"resource":"r1","status":"busy","current_job":"job-1"},` +
		`{"resource":"r2","status":"idle","current_job":null}],` +
		`"jobs":[{"job":"job-1","order":"o1","next_step":"s1","location":"b1","quantity":1}]}}`
	events, err := ParseEventStream([]byte(valid))
	if err != nil {
		t.Fatalf("valid day_snapshot rejected: %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("got %d events, want 1", len(events))
	}
	empty := `{"seq":0,"time":1,"type":"day_snapshot","payload":{"buffers":[],"resources":[],"jobs":[]}}`
	if _, err := ParseEventStream([]byte(empty)); err != nil {
		t.Fatalf("empty day_snapshot rejected: %v", err)
	}
	// Push-source jobs in the real CLI carry empty order/next_step.
	pushJob := `{"seq":0,"time":1,"type":"day_snapshot","payload":` +
		`{"buffers":[],"resources":[],"jobs":[{"job":"job-1","order":"","next_step":"","location":"source/out","quantity":1}]}}`
	if _, err := ParseEventStream([]byte(pushJob)); err != nil {
		t.Fatalf("push-source job snapshot rejected: %v", err)
	}

	payload := func(mutated string) string {
		return `{"seq":0,"time":1,"type":"day_snapshot","payload":` + mutated + `}`
	}
	invalid := []string{
		payload(`{"buffers":[{"buffer":"b1","item":"plate","quantity":3,"extra":1}],"resources":[],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[{"resource":"r1","status":"working","current_job":null}],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[{"resource":"r1","status":"idle"}],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[{"resource":"r1","status":"idle","current_job":42}],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[{"resource":"r1","status":"idle","current_job":""}],"jobs":[]}`),
		payload(`{"buffers":[{"buffer":"b1","item":"plate","quantity":-1}],"resources":[],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[],"jobs":[{"job":"j1","order":"o1","next_step":"s1","location":"b1","quantity":-2}]}`),
		payload(`{"buffers":{},"resources":[],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[],"jobs":[],"extra":[]}`),
		payload(`{"buffers":[],"resources":[{"resource":"r1","status":"idle","current_job":null,"extra":1}],"jobs":[]}`),
		payload(`{"buffers":[],"resources":[],"jobs":[{"job":"j1","order":"o1","next_step":"s1","location":"b1"}]}`),
		payload(`{"buffers":[{"buffer":"b1","item":"plate","quantity":1.5}],"resources":[],"jobs":[]}`),
		payload(`{"buffers":null,"resources":[],"jobs":[]}`),
	}
	for _, record := range invalid {
		if _, err := ParseEventStream([]byte(record)); err == nil {
			t.Errorf("ParseEventStream(%q) succeeded, want error", record)
		}
	}
}

const validRunSummaryLine = `{"seq":9,"time":5,"type":"run_summary","payload":` +
	`{"kpis":{"windowStart":0,"windowEnd":5,` +
	`"products":[{"product":"plate","completed":3,"throughputPerTick":0.6,"meanCycleTime":2,"p95CycleTime":3}],` +
	`"resources":[{"resource":"assembler/resource","utilization":0.4,"downtimeFraction":0,"jobsProcessed":3}],` +
	`"buffers":[{"buffer":"assembler/buffer","meanLevel":1.5,"maxLevel":4,"meanWait":0}],` +
	`"meanWip":0.2,"ordersCompleted":1,"ordersLate":0,"stockoutEvents":2},` +
	`"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":8,` +
	`"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}}`

func TestU8RunSummaryPayloadValidation(t *testing.T) {
	stream := `{"seq":0,"time":1,"type":"day_snapshot","payload":{"buffers":[],"resources":[],"jobs":[]}}` + "\n" + validRunSummaryLine
	events, err := ParseEventStream([]byte(stream))
	if err != nil {
		t.Fatalf("valid trailing run_summary rejected: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("got %d events, want 2", len(events))
	}
	// Empty product/resource/buffer lists are structurally valid.
	empty := `{"seq":0,"time":5,"type":"run_summary","payload":{"kpis":{"windowStart":0,"windowEnd":5,"products":[],"resources":[],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}}`
	if _, err := ParseEventStream([]byte(empty)); err != nil {
		t.Fatalf("empty-lists run_summary rejected: %v", err)
	}

	payload := func(mutated string) string {
		return `{"seq":0,"time":5,"type":"run_summary","payload":` + mutated + `}`
	}
	validKpis := `"kpis":{"windowStart":0,"windowEnd":5,"products":[],"resources":[],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0}`
	invalid := []string{
		payload(`{` + validKpis + `}`), // missing meta
		payload(`{` + validKpis + `,"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"},"extra":1}`),                                                                                                                                                                                                                            // extra payload key
		payload(`{"kpis":{"windowStart":0,"windowEnd":5,"products":[],"resources":[],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                                        // kpis missing stockoutEvents
		payload(`{"kpis":{"windowStart":6,"windowEnd":5,"products":[],"resources":[],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                     // window inverted
		payload(`{"kpis":{"windowStart":0,"windowEnd":5,"products":[{"product":"plate","completed":1,"throughputPerTick":0,"meanCycleTime":0,"p95CycleTime":0,"extra":1}],"resources":[],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`), // product extra key
		payload(`{"kpis":{"windowStart":0,"windowEnd":5,"products":[],"resources":[{"resource":"r","utilization":1.5,"downtimeFraction":0,"jobsProcessed":0}],"buffers":[],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                            // utilization > 1
		payload(`{"kpis":{"windowStart":0,"windowEnd":5,"products":[],"resources":[],"buffers":[{"buffer":"b","meanLevel":-1,"maxLevel":0,"meanWait":0}],"meanWip":0,"ordersCompleted":0,"ordersLate":0,"stockoutEvents":0},"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                              // negative meanLevel
		payload(`{` + validKpis + `,"meta":{"seed":1,"horizonDays":5,"warmupDays":5,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                                                                                                                                                      // warmup == horizon
		payload(`{` + validKpis + `,"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdeg","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                                                                                                                                                      // non-hex hash
		payload(`{` + validKpis + `,"meta":{"seed":-1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                                                                                                                                                     // negative seed
		payload(`{` + validKpis + `,"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789ABCDEF","scenarioHash":"fedcba9876543210","libraryVersion":"1.0.0"}}`),                                                                                                                                                                                                                                      // uppercase hash
		payload(`{` + validKpis + `,"meta":{"seed":1,"horizonDays":5,"warmupDays":0,"eventsProcessed":0,"modelHash":"0123456789abcdef","scenarioHash":"fedcba9876543210"}}`),                                                                                                                                                                                                                                                               // missing libraryVersion
	}
	for _, record := range invalid {
		if _, err := ParseEventStream([]byte(record)); err == nil {
			t.Errorf("ParseEventStream(%q) succeeded, want error", record)
		}
	}

	// run_summary must be the final record, at most once.
	notLast := validRunSummaryLine + "\n" + `{"seq":10,"time":5,"type":"order_cancelled","payload":{"order":"o-1"}}`
	if _, err := ParseEventStream([]byte(notLast)); err == nil {
		t.Errorf("run_summary not last succeeded, want error")
	}
	duplicate := `{"seq":0,"time":1,"type":"order_cancelled","payload":{"order":"o-1"}}` + "\n" + validRunSummaryLine + "\n" + strings.Replace(validRunSummaryLine, `"seq":9`, `"seq":10`, 1)
	if _, err := ParseEventStream([]byte(duplicate)); err == nil {
		t.Errorf("duplicate run_summary succeeded, want error")
	}
}
