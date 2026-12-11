package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os/exec"

	oamdomain "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simdomain"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
)

// Factory simulation endpoints (Process playground), ported from
// factory_core's backend semantics: strict schematic validation in Go,
// then the vendored factory_cli (--layout-stdin, NDJSON stdout,
// structured stderr diagnostics) does the simulation. The file-based
// simrunner.Runner (architecture-doc FactoryDef contract) is separate
// and untouched.
//
// Access mirrors the sidebar: the playground is for founders, so every
// operation requires an authenticated owner principal (401 anonymous,
// 403 any other role). Authenticate itself only records the principal;
// handlers enforce, as the Cost handlers do.

// simulationAccess reports 0 for an authenticated owner, 401 for an
// anonymous caller, and 403 for any other authenticated role.
func simulationAccess(ctx context.Context) int {
	p, ok := PrincipalFrom(ctx)
	if !ok {
		return http.StatusUnauthorized
	}
	if p.Role != oamdomain.RoleOwner {
		return http.StatusForbidden
	}
	return 0
}

// maxSafeInteger bounds reportable estimates to the JS safe range.
const maxSafeInteger = 1<<53 - 1

func (s *Server) simConfigured() bool {
	return s.simRunner != nil && s.simRunner.Configured()
}

// decodeSimulationSchematic marshals the generated request schematic
// back to JSON and runs factory_core's strict field/shape validation,
// returning the validated model plus the normalized payload to forward
// to the CLI. On failure it returns the 400 detail message.
func decodeSimulationSchematic(schematic oapi.Schematic) (simdomain.Schematic, []byte, string) {
	raw, err := json.Marshal(schematic)
	if err != nil {
		return simdomain.Schematic{}, nil, "Unable to encode schematic for simulator."
	}
	if err := simdomain.ValidateSchematicFields(raw); err != nil {
		return simdomain.Schematic{}, nil, "Schematic does not match the supported format."
	}
	var model simdomain.Schematic
	if err := simdomain.DecodeStrict(raw, &model); err != nil {
		return simdomain.Schematic{}, nil, "Schematic does not match the supported format."
	}
	if err := simdomain.ValidateSchematic(model); err != nil {
		return simdomain.Schematic{}, nil, err.Error()
	}
	payload, err := json.Marshal(model)
	if err != nil {
		return simdomain.Schematic{}, nil, "Unable to encode schematic for simulator."
	}
	return model, payload, ""
}

// applyScenario validates an optional run scenario and, when present,
// wraps the schematic payload in the CLI envelope
// {"schematic": ..., "scenario": ...}. Returns the normalized scenario
// (defaults when absent), the payload to execute, and a 400 detail.
func applyScenario(model simdomain.Schematic, payload []byte, scenario *oapi.Scenario) (simdomain.Scenario, []byte, string) {
	scen := simdomain.DefaultScenario()
	if scenario == nil {
		return scen, payload, ""
	}
	rawScenario, err := json.Marshal(scenario)
	if err != nil {
		return scen, nil, "Unable to encode scenario for simulator."
	}
	blockIDs := make(map[string]struct{}, len(model.Blocks))
	processorBlockIDs := make(map[string]struct{}, len(model.Blocks))
	for _, item := range model.Blocks {
		blockIDs[item.ID] = struct{}{}
		if !item.Config.Enabled {
			continue
		}
		for _, rawPart := range item.Config.Parts {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(rawPart, &header); err == nil && header.Type == "processor" {
				processorBlockIDs[item.ID] = struct{}{}
			}
		}
	}
	parsed, err := simdomain.ValidateScenario(rawScenario, blockIDs, processorBlockIDs)
	if err != nil {
		return scen, nil, err.Error()
	}
	envelope, err := json.Marshal(struct {
		Schematic json.RawMessage `json:"schematic"`
		Scenario  json.RawMessage `json:"scenario"`
	}{Schematic: payload, Scenario: rawScenario})
	if err != nil {
		return scen, nil, "Unable to encode scenario for simulator."
	}
	return parsed, envelope, ""
}

func convertDiagnostics(diags []simdomain.Diagnostic) []oapi.Diagnostic {
	out := make([]oapi.Diagnostic, 0, len(diags))
	for _, d := range diags {
		out = append(out, oapi.Diagnostic{
			Severity: oapi.DiagnosticSeverity(d.Severity),
			Path:     d.Path,
			Message:  d.Message,
			BlockId:  d.BlockID,
		})
	}
	return out
}

// simCLIDiagnostics maps CLI exit failures to a 422 VerificationResult:
// exit 1 (verification diagnostics) always, exit 2 only when the CLI
// emitted structured --diagnostics-json lines. Reports whether err was
// a mappable CLI exit.
func simCLIDiagnostics(err error, stderr string) (oapi.VerificationResult, bool) {
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		return oapi.VerificationResult{}, false
	}
	switch exitErr.ExitCode() {
	case 1:
		diags := convertDiagnostics(simdomain.DiagnosticsFromStderr(stderr))
		return oapi.VerificationResult{Valid: false, Errors: &diags}, true
	case 2:
		diags, ok := simdomain.ParseDiagnostics(stderr)
		if !ok {
			return oapi.VerificationResult{}, false
		}
		converted := convertDiagnostics(diags)
		return oapi.VerificationResult{Valid: false, Errors: &converted}, true
	}
	return oapi.VerificationResult{}, false
}

func convertSimEvents(raws []json.RawMessage) ([]oapi.SimulationEvent, error) {
	events := make([]oapi.SimulationEvent, 0, len(raws))
	for _, raw := range raws {
		var record struct {
			Seq     int                    `json:"seq"`
			Time    int                    `json:"time"`
			Type    string                 `json:"type"`
			Payload map[string]interface{} `json:"payload"`
		}
		if err := json.Unmarshal(raw, &record); err != nil {
			return nil, fmt.Errorf("decode simulator event: %w", err)
		}
		events = append(events, oapi.SimulationEvent{
			Seq:     record.Seq,
			Time:    record.Time,
			Type:    oapi.SimulationEventType(record.Type),
			Payload: record.Payload,
		})
	}
	return events, nil
}

func simUnconfiguredProblem() oapi.Problem {
	return problem(http.StatusServiceUnavailable, errors.New("FACTORY_SIMULATOR_CLI is not configured."))
}

func (s *Server) RunSchematic(ctx context.Context, req oapi.RunSchematicRequestObject) (oapi.RunSchematicResponseObject, error) {
	switch simulationAccess(ctx) {
	case http.StatusUnauthorized:
		return oapi.RunSchematic401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	case http.StatusForbidden:
		return oapi.RunSchematic403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, errors.New("simulation playground is available to company owners")))}, nil
	}
	if !s.simConfigured() {
		return oapi.RunSchematic503ApplicationProblemPlusJSONResponse{
			UnexpectedErrorApplicationProblemPlusJSONResponse: oapi.UnexpectedErrorApplicationProblemPlusJSONResponse(simUnconfiguredProblem()),
		}, nil
	}
	model, payload, detail := decodeSimulationSchematic(req.Body.Schematic)
	if detail != "" {
		return oapi.RunSchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(problem(http.StatusBadRequest, errors.New(detail))),
		}, nil
	}
	scen, payload, detail := applyScenario(model, payload, req.Body.Scenario)
	if detail != "" {
		return oapi.RunSchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(problem(http.StatusBadRequest, errors.New(detail))),
		}, nil
	}
	if simrunner.EstimateOutputBytes(model, scen) > simrunner.MaxOutputBytes {
		return oapi.RunSchematic413ApplicationProblemPlusJSONResponse(problem(http.StatusRequestEntityTooLarge, errors.New("Estimated simulator output exceeds the 16 MB limit."))), nil
	}

	events, stderr, err := s.simRunner.Execute(ctx, payload)
	if err != nil {
		if errors.Is(err, simrunner.ErrTimeout) {
			return oapi.RunSchematic504ApplicationProblemPlusJSONResponse(problem(http.StatusGatewayTimeout, errors.New("simulator CLI exceeded the run time limit"))), nil
		}
		if errors.Is(err, simrunner.ErrOutputTooLarge) {
			return oapi.RunSchematic413ApplicationProblemPlusJSONResponse(problem(http.StatusRequestEntityTooLarge, errors.New("Simulator output exceeds the 16 MB limit."))), nil
		}
		if result, ok := simCLIDiagnostics(err, stderr); ok {
			return oapi.RunSchematic422JSONResponse(result), nil
		}
		return nil, fmt.Errorf("simulator run failed: %w; stderr: %s", err, stderr)
	}
	source := oapi.Simulator
	if len(events) == 0 {
		// Demo fallback: only when the CLI emits nothing at all. The
		// vendored CLI streams real events, so this normally never
		// triggers; when it does, events are labeled source=demo.
		events, err = simdomain.GenerateDemoEvents(model)
		if err != nil {
			return nil, fmt.Errorf("generate demo simulation events: %w", err)
		}
		source = oapi.Demo
	}
	converted, err := convertSimEvents(events)
	if err != nil {
		return nil, err
	}
	return oapi.RunSchematic200JSONResponse{Status: oapi.Completed, Source: source, Events: converted}, nil
}

func (s *Server) EstimateSimulationRun(ctx context.Context, req oapi.EstimateSimulationRunRequestObject) (oapi.EstimateSimulationRunResponseObject, error) {
	switch simulationAccess(ctx) {
	case http.StatusUnauthorized:
		return oapi.EstimateSimulationRun401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	case http.StatusForbidden:
		return oapi.EstimateSimulationRun403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, errors.New("simulation playground is available to company owners")))}, nil
	}
	model, payload, detail := decodeSimulationSchematic(req.Body.Schematic)
	if detail != "" {
		return oapi.EstimateSimulationRun400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(problem(http.StatusBadRequest, errors.New(detail))),
		}, nil
	}
	scen, _, detail := applyScenario(model, payload, req.Body.Scenario)
	if detail != "" {
		return oapi.EstimateSimulationRun400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(problem(http.StatusBadRequest, errors.New(detail))),
		}, nil
	}
	// The estimator saturates far beyond the JS safe-integer range;
	// clamp the reported figure so clients that require safe integers
	// still see an (over-budget) number instead of discarding it. The
	// pre-flight 413 decision in RunSchematic uses the unclamped value.
	estimated := simrunner.EstimateOutputBytes(model, scen)
	if estimated > maxSafeInteger {
		estimated = maxSafeInteger
	}
	return oapi.EstimateSimulationRun200JSONResponse{
		EstimatedBytes: int(estimated),
		BudgetBytes:    oapi.EstimateResultBudgetBytes(simrunner.MaxOutputBytes),
	}, nil
}

func (s *Server) VerifySchematic(ctx context.Context, req oapi.VerifySchematicRequestObject) (oapi.VerifySchematicResponseObject, error) {
	switch simulationAccess(ctx) {
	case http.StatusUnauthorized:
		return oapi.VerifySchematic401ApplicationProblemPlusJSONResponse{UnauthorizedApplicationProblemPlusJSONResponse: unauthorized()}, nil
	case http.StatusForbidden:
		return oapi.VerifySchematic403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: oapi.ForbiddenApplicationProblemPlusJSONResponse(problem(http.StatusForbidden, errors.New("simulation playground is available to company owners")))}, nil
	}
	if !s.simConfigured() {
		return oapi.VerifySchematic503ApplicationProblemPlusJSONResponse{
			UnexpectedErrorApplicationProblemPlusJSONResponse: oapi.UnexpectedErrorApplicationProblemPlusJSONResponse(simUnconfiguredProblem()),
		}, nil
	}
	_, payload, detail := decodeSimulationSchematic(req.Body.Schematic)
	if detail != "" {
		return oapi.VerifySchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse(problem(http.StatusBadRequest, errors.New(detail))),
		}, nil
	}
	message, stderr, err := s.simRunner.ExecuteVerification(ctx, payload)
	if err != nil {
		if errors.Is(err, simrunner.ErrTimeout) {
			return oapi.VerifySchematic504ApplicationProblemPlusJSONResponse(problem(http.StatusGatewayTimeout, errors.New("verifier CLI exceeded the run time limit"))), nil
		}
		if errors.Is(err, simrunner.ErrOutputTooLarge) {
			return oapi.VerifySchematic413ApplicationProblemPlusJSONResponse(problem(http.StatusRequestEntityTooLarge, errors.New("Simulator output exceeds the 16 MB limit."))), nil
		}
		if result, ok := simCLIDiagnostics(err, stderr); ok {
			return oapi.VerifySchematic422JSONResponse(result), nil
		}
		return nil, fmt.Errorf("schematic verification failed: %w; stderr: %s", err, stderr)
	}
	return oapi.VerifySchematic200JSONResponse{Valid: true, Message: &message}, nil
}
