package simdomain

import (
	"encoding/json"
	"testing"
)

func TestValidateScenarioAlignment(t *testing.T) {
	blockIDs := map[string]struct{}{"source": {}, "assembler": {}}
	processorBlockIDs := map[string]struct{}{"assembler": {}}

	valid := []string{
		`{"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":1,"releaseDay":0,"priority":2147483647}]}`,
		`{"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":1,"releaseDay":0,"priority":-2147483648}]}`,
		`{"horizonDays":5,"calendars":[{"blockId":"assembler","periodDays":7,"windows":[{"startDay":0,"endDay":5}]}]}`,
	}
	for _, scenario := range valid {
		if _, err := ValidateScenario(json.RawMessage(scenario), blockIDs, processorBlockIDs); err != nil {
			t.Errorf("ValidateScenario(%s) rejected, want ok: %v", scenario, err)
		}
	}

	invalid := []string{
		`{"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":1,"releaseDay":0,"priority":2147483648}]}`,
		`{"horizonDays":5,"orders":[{"id":"o1","item":"plate","quantity":1,"releaseDay":0,"priority":-2147483649}]}`,
		// Calendar on a source-only block (exists, but no processor part).
		`{"horizonDays":5,"calendars":[{"blockId":"source","periodDays":7,"windows":[{"startDay":0,"endDay":5}]}]}`,
	}
	for _, scenario := range invalid {
		if _, err := ValidateScenario(json.RawMessage(scenario), blockIDs, processorBlockIDs); err == nil {
			t.Errorf("ValidateScenario(%s) succeeded, want error", scenario)
		}
	}
}

func TestParseDiagnostics(t *testing.T) {
	stderr := "Schematic parsed: 3 blocks, 2 connections.\n" +
		`{"severity":"error","path":"$.blocks[1]","message":"Destination unreachable.","blockId":"destination"}` + "\n" +
		`{"severity":"warning","path":"$.connections[0]","message":"fallback transport."}` + "\n"
	diagnostics, ok := ParseDiagnostics(stderr)
	if !ok || len(diagnostics) != 2 {
		t.Fatalf("ParseDiagnostics got %#v ok=%v, want 2 diagnostics", diagnostics, ok)
	}
	if diagnostics[0].BlockID == nil || *diagnostics[0].BlockID != "destination" {
		t.Fatalf("first diagnostic blockId = %v", diagnostics[0].BlockID)
	}
	if diagnostics[1].Severity != "warning" || diagnostics[1].BlockID != nil {
		t.Fatalf("second diagnostic = %#v", diagnostics[1])
	}

	if _, ok := ParseDiagnostics("error: plain human line\n"); ok {
		t.Fatalf("human-only stderr must not parse as structured diagnostics")
	}
	if _, ok := ParseDiagnostics(`{"severity":"bogus","path":"$","message":"x"}`); ok {
		t.Fatalf("unknown severity must not parse")
	}
	if _, ok := ParseDiagnostics(`{"severity":"error","path":"$","message":"x","extra":1}`); ok {
		t.Fatalf("unknown keys must not parse")
	}

	fallback := DiagnosticsFromStderr("error: Add at least one enabled Source.\nerror: second line\n")
	if len(fallback) != 2 || fallback[0].Path != "$" || fallback[0].Severity != "error" ||
		fallback[0].Message != "Add at least one enabled Source." {
		t.Fatalf("fallback diagnostics = %#v", fallback)
	}
}
