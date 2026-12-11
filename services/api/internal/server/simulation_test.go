package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	oamapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	oamdomain "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
)

// simCtx returns a context carrying an authenticated principal with
// the given role, as server.Authenticate would store it.
func simCtx(role oamdomain.Role) context.Context {
	return context.WithValue(context.Background(), principalKey{}, oamapp.Principal{Role: role})
}

const testSchematicJSON = `{
  "schemaVersion": "1.0",
  "grid": {"columns": 128, "rows": 128, "coordinateSystem": "zero-based"},
  "blocks": [
    {"id": "source", "name": "Source", "position": {"column": 1, "row": 1},
     "config": {"capacityPerMinute": 60, "enabled": true, "parts": [
       {"type": "source", "item": "ore", "quantityPerCycle": 2, "intervalTicks": 4}]}},
    {"id": "assembler", "name": "Assembler", "position": {"column": 2, "row": 1},
     "config": {"capacityPerMinute": 45, "enabled": true, "parts": [
       {"type": "processor", "inputItem": "ore", "outputItem": "plate", "processingTicks": 3, "scrapPercent": 1},
       {"type": "buffer", "item": "plate", "capacity": 10, "initialStock": 2}]}},
    {"id": "destination", "name": "Destination", "position": {"column": 3, "row": 1},
     "config": {"capacityPerMinute": 90, "enabled": true, "parts": [
       {"type": "sink", "item": "plate", "quantityPerCycle": 1}]}}
  ],
  "connections": [
    {"id": "ore-line", "from": "source", "to": "assembler", "delayTicks": 2},
    {"id": "plate-line", "from": "assembler", "to": "destination", "delayTicks": 3}
  ]
}`

// fakeSimCLI writes a script that records stdin to a file, then either
// prints one valid event line (mode "run") or emits a structured
// diagnostic on stderr and exits 1 (mode "verify-fail").
func fakeSimCLI(t *testing.T, mode string) (cliPath, stdinFile string) {
	t.Helper()
	dir := t.TempDir()
	stdinFile = filepath.Join(dir, "stdin.json")
	cliPath = filepath.Join(dir, "factory_cli")
	var script string
	switch mode {
	case "run":
		script = "#!/bin/sh\ncat > " + stdinFile + "\n" +
			`printf '%s\n' '{"seq":0,"time":0,"type":"order_released","payload":{"order":"o1","product":"plate","quantity":1}}'` + "\n"
	case "empty":
		script = "#!/bin/sh\ncat > " + stdinFile + "\n"
	case "sleep":
		script = "#!/bin/sh\ncat > /dev/null\nsleep 2\n" +
			`printf '%s\n' '{"seq":0,"time":0,"type":"order_released","payload":{"order":"o1","product":"plate","quantity":1}}'` + "\n"
	case "verify-fail":
		script = "#!/bin/sh\ncat > /dev/null\n" +
			`printf '%s\n' '{"severity":"error","path":"$.blocks[2]","message":"Destination cannot be reached.","blockId":"destination"}' >&2` + "\n" +
			"exit 1\n"
	default:
		t.Fatalf("unknown fake CLI mode %q", mode)
	}
	if err := os.WriteFile(cliPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return cliPath, stdinFile
}

func simServer(cliPath string) *Server {
	var opts []Option
	if cliPath != "" {
		opts = append(opts, WithSimulationRunner(simrunner.NewCLIRunner(cliPath, 5*time.Second)))
	}
	return New(nil, nil, nil, nil, nil, opts...)
}

func decodeRunRequest(t *testing.T, withScenario bool) *oapi.RunSchematicRequest {
	t.Helper()
	body := `{"schematic":` + testSchematicJSON
	if withScenario {
		body += `,"scenario":{"horizonDays":5,"seed":7}`
	}
	body += `}`
	var req oapi.RunSchematicRequest
	if err := json.Unmarshal([]byte(body), &req); err != nil {
		t.Fatal(err)
	}
	return &req
}

func TestRunSchematicForwardsPartsAndScenarioEnvelope(t *testing.T) {
	cliPath, stdinFile := fakeSimCLI(t, "run")
	s := simServer(cliPath)

	resp, err := s.RunSchematic(simCtx(oamdomain.RoleOwner), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, true)})
	if err != nil {
		t.Fatal(err)
	}
	ok, isOK := resp.(oapi.RunSchematic200JSONResponse)
	if !isOK {
		t.Fatalf("response type = %T, want RunSchematic200JSONResponse", resp)
	}
	if ok.Source != oapi.Simulator {
		t.Fatalf("source = %q, want simulator", ok.Source)
	}
	if len(ok.Events) != 1 || ok.Events[0].Type != oapi.SimulationEventType("order_released") {
		t.Fatalf("events = %+v, want one order_released", ok.Events)
	}
	payload, err := os.ReadFile(stdinFile)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"inputItem":"ore"`, `"processingTicks":3`, `"scenario"`, `"horizonDays":5`} {
		if !strings.Contains(string(payload), want) {
			t.Fatalf("CLI payload missing %s:\n%s", want, payload)
		}
	}
}

func TestRunSchematicUnconfiguredReturns503(t *testing.T) {
	s := simServer("")
	resp, err := s.RunSchematic(simCtx(oamdomain.RoleOwner), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is503 := resp.(oapi.RunSchematic503ApplicationProblemPlusJSONResponse); !is503 {
		t.Fatalf("response type = %T, want RunSchematic503…", resp)
	}
}

func TestVerifySchematicDiagnostics422(t *testing.T) {
	cliPath, _ := fakeSimCLI(t, "verify-fail")
	s := simServer(cliPath)

	var req oapi.VerifySchematicRequest
	if err := json.Unmarshal([]byte(`{"schematic":`+testSchematicJSON+`}`), &req); err != nil {
		t.Fatal(err)
	}
	resp, err := s.VerifySchematic(simCtx(oamdomain.RoleOwner), oapi.VerifySchematicRequestObject{Body: &req})
	if err != nil {
		t.Fatal(err)
	}
	failed, is422 := resp.(oapi.VerifySchematic422JSONResponse)
	if !is422 {
		t.Fatalf("response type = %T, want VerifySchematic422JSONResponse", resp)
	}
	if failed.Valid || failed.Errors == nil || len(*failed.Errors) != 1 {
		t.Fatalf("422 body = %+v, want valid=false with one diagnostic", failed)
	}
	d := (*failed.Errors)[0]
	if d.Severity != oapi.DiagnosticSeverity("error") || d.Path != "$.blocks[2]" || d.BlockId == nil || *d.BlockId != "destination" {
		t.Fatalf("diagnostic = %+v", d)
	}
}

func TestRunSchematicRequiresAuthenticatedOwner(t *testing.T) {
	cliPath, _ := fakeSimCLI(t, "run")
	s := simServer(cliPath)

	resp, err := s.RunSchematic(context.Background(), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is401 := resp.(oapi.RunSchematic401ApplicationProblemPlusJSONResponse); !is401 {
		t.Fatalf("anonymous response type = %T, want RunSchematic401…", resp)
	}

	resp, err = s.RunSchematic(simCtx(oamdomain.RoleEmployee), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is403 := resp.(oapi.RunSchematic403ApplicationProblemPlusJSONResponse); !is403 {
		t.Fatalf("employee response type = %T, want RunSchematic403…", resp)
	}
}

func TestSimulationHandlersRequireOwnerAllOps(t *testing.T) {
	cliPath, _ := fakeSimCLI(t, "run")
	s := simServer(cliPath)

	var verifyReq oapi.VerifySchematicRequest
	if err := json.Unmarshal([]byte(`{"schematic":`+testSchematicJSON+`}`), &verifyReq); err != nil {
		t.Fatal(err)
	}
	resp, err := s.VerifySchematic(context.Background(), oapi.VerifySchematicRequestObject{Body: &verifyReq})
	if err != nil {
		t.Fatal(err)
	}
	if _, is401 := resp.(oapi.VerifySchematic401ApplicationProblemPlusJSONResponse); !is401 {
		t.Fatalf("verify anonymous type = %T, want VerifySchematic401…", resp)
	}
	resp, err = s.VerifySchematic(simCtx(oamdomain.RoleSupervisor), oapi.VerifySchematicRequestObject{Body: &verifyReq})
	if err != nil {
		t.Fatal(err)
	}
	if _, is403 := resp.(oapi.VerifySchematic403ApplicationProblemPlusJSONResponse); !is403 {
		t.Fatalf("verify supervisor type = %T, want VerifySchematic403…", resp)
	}

	estResp, err := s.EstimateSimulationRun(context.Background(), oapi.EstimateSimulationRunRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is401 := estResp.(oapi.EstimateSimulationRun401ApplicationProblemPlusJSONResponse); !is401 {
		t.Fatalf("estimate anonymous type = %T, want EstimateSimulationRun401…", estResp)
	}
	estResp, err = s.EstimateSimulationRun(simCtx(oamdomain.RoleEmployee), oapi.EstimateSimulationRunRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is403 := estResp.(oapi.EstimateSimulationRun403ApplicationProblemPlusJSONResponse); !is403 {
		t.Fatalf("estimate employee type = %T, want EstimateSimulationRun403…", estResp)
	}
}

func TestVerifySchematicUnconfiguredReturns503(t *testing.T) {
	s := simServer("")
	var req oapi.VerifySchematicRequest
	if err := json.Unmarshal([]byte(`{"schematic":`+testSchematicJSON+`}`), &req); err != nil {
		t.Fatal(err)
	}
	resp, err := s.VerifySchematic(simCtx(oamdomain.RoleOwner), oapi.VerifySchematicRequestObject{Body: &req})
	if err != nil {
		t.Fatal(err)
	}
	if _, is503 := resp.(oapi.VerifySchematic503ApplicationProblemPlusJSONResponse); !is503 {
		t.Fatalf("response type = %T, want VerifySchematic503…", resp)
	}
}

func TestRunSchematicDemoFallbackLabelsSource(t *testing.T) {
	cliPath, _ := fakeSimCLI(t, "empty")
	s := simServer(cliPath)

	resp, err := s.RunSchematic(simCtx(oamdomain.RoleOwner), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	ok, isOK := resp.(oapi.RunSchematic200JSONResponse)
	if !isOK {
		t.Fatalf("response type = %T, want RunSchematic200JSONResponse", resp)
	}
	if ok.Source != oapi.Demo {
		t.Fatalf("source = %q, want demo (CLI emitted nothing)", ok.Source)
	}
	if len(ok.Events) == 0 {
		t.Fatal("demo fallback returned no events")
	}
}

func TestRunSchematicPreflight413SkipsCLI(t *testing.T) {
	cliPath, stdinFile := fakeSimCLI(t, "run")
	s := simServer(cliPath)

	body := `{"schematic":` + testSchematicJSON + `,"scenario":{"horizonDays":10000000,"seed":1}}`
	var req oapi.RunSchematicRequest
	if err := json.Unmarshal([]byte(body), &req); err != nil {
		t.Fatal(err)
	}
	resp, err := s.RunSchematic(simCtx(oamdomain.RoleOwner), oapi.RunSchematicRequestObject{Body: &req})
	if err != nil {
		t.Fatal(err)
	}
	if _, is413 := resp.(oapi.RunSchematic413ApplicationProblemPlusJSONResponse); !is413 {
		t.Fatalf("response type = %T, want RunSchematic413…", resp)
	}
	if _, err := os.Stat(stdinFile); !os.IsNotExist(err) {
		t.Fatalf("CLI stdin file should not exist on pre-flight rejection (stat err = %v)", err)
	}
}

func TestRunSchematicTimeoutReturns504(t *testing.T) {
	cliPath, _ := fakeSimCLI(t, "sleep")
	s := New(nil, nil, nil, nil, nil, WithSimulationRunner(simrunner.NewCLIRunner(cliPath, 150*time.Millisecond)))

	resp, err := s.RunSchematic(simCtx(oamdomain.RoleOwner), oapi.RunSchematicRequestObject{Body: decodeRunRequest(t, false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, is504 := resp.(oapi.RunSchematic504ApplicationProblemPlusJSONResponse); !is504 {
		t.Fatalf("response type = %T, want RunSchematic504…", resp)
	}
}

func TestEstimateSimulationRunWithoutCLI(t *testing.T) {
	s := simServer("")
	resp, err := s.EstimateSimulationRun(simCtx(oamdomain.RoleOwner), oapi.EstimateSimulationRunRequestObject{Body: decodeRunRequest(t, true)})
	if err != nil {
		t.Fatal(err)
	}
	ok, isOK := resp.(oapi.EstimateSimulationRun200JSONResponse)
	if !isOK {
		t.Fatalf("response type = %T, want EstimateSimulationRun200JSONResponse", resp)
	}
	if int64(ok.BudgetBytes) != simrunner.MaxOutputBytes {
		t.Fatalf("budget = %d, want %d", ok.BudgetBytes, simrunner.MaxOutputBytes)
	}
	if ok.EstimatedBytes <= 0 {
		t.Fatalf("estimatedBytes = %d, want > 0", ok.EstimatedBytes)
	}
}
