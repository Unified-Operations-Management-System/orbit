// Package server implements the handlers declared by the OpenAPI contract.
//
// The method set is generated (oapi.StrictServerInterface): when someone adds an
// operation to packages/api-spec and regenerates, this package stops compiling
// until the new handler exists. Request bodies and params arrive already
// validated against the spec (see internal/httpx.RequestValidator).
package server

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
)

type Server struct {
	store *store
	sim   *simrunner.Runner
}

// Compile-time check that every operation in the spec is implemented.
var _ oapi.StrictServerInterface = (*Server)(nil)

func New() *Server {
	return NewWithSim("", 0)
}

func NewWithSim(binary string, timeoutSeconds int) *Server {
	runner := &simrunner.Runner{Binary: binary}
	if timeoutSeconds > 0 {
		runner.Timeout = simrunner.DefaultTimeout
	}
	return &Server{store: newStore(), sim: runner}
}

func (s *Server) GetHealth(ctx context.Context, _ oapi.GetHealthRequestObject) (oapi.GetHealthResponseObject, error) {
	return oapi.GetHealth200JSONResponse{Status: oapi.Ok}, nil
}

func (s *Server) ListTodos(ctx context.Context, _ oapi.ListTodosRequestObject) (oapi.ListTodosResponseObject, error) {
	return oapi.ListTodos200JSONResponse(s.store.list()), nil
}

func (s *Server) CreateTodo(ctx context.Context, req oapi.CreateTodoRequestObject) (oapi.CreateTodoResponseObject, error) {
	return oapi.CreateTodo201JSONResponse(s.store.create(req.Body.Title)), nil
}

func (s *Server) UpdateTodo(ctx context.Context, req oapi.UpdateTodoRequestObject) (oapi.UpdateTodoResponseObject, error) {
	todo, ok := s.store.setDone(req.Id, req.Body.Done)
	if !ok {
		return oapi.UpdateTodo404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: notFound()}, nil
	}
	return oapi.UpdateTodo200JSONResponse(todo), nil
}

func (s *Server) DeleteTodo(ctx context.Context, req oapi.DeleteTodoRequestObject) (oapi.DeleteTodoResponseObject, error) {
	if !s.store.delete(req.Id) {
		return oapi.DeleteTodo404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: notFound()}, nil
	}
	return oapi.DeleteTodo204Response{}, nil
}

func notFound() oapi.NotFoundApplicationProblemPlusJSONResponse {
	detail := "todo not found"
	return oapi.NotFoundApplicationProblemPlusJSONResponse{Title: "Not Found", Status: 404, Detail: &detail}
}

func problem(status int, detail string, errs []oapi.FieldError) oapi.Problem {
	title := "Error"
	switch status {
	case 400:
		title = "Bad Request"
	case 413:
		title = "Content Too Large"
	case 500:
		title = "Internal Server Error"
	case 503:
		title = "Service Unavailable"
	case 422:
		title = "Unprocessable Entity"
	}
	p := oapi.Problem{Title: title, Status: status}
	if detail != "" {
		p.Detail = &detail
	}
	if len(errs) > 0 {
		p.Errors = &errs
	}
	return p
}

func (s *Server) RunSchematic(ctx context.Context, req oapi.RunSchematicRequestObject) (oapi.RunSchematicResponseObject, error) {
	if s.sim == nil || s.sim.Binary == "" {
		p := problem(503, "Simulator CLI is not configured.", nil)
		return oapi.RunSchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 503}, nil
	}
	if req.Body == nil {
		p := problem(400, "Request must include a schematic.", nil)
		return oapi.RunSchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse{Title: p.Title, Status: 400, Detail: p.Detail},
		}, nil
	}
	raw, err := json.Marshal(req.Body.Schematic)
	if err != nil {
		p := problem(500, "Unable to encode schematic for simulator.", nil)
		return oapi.RunSchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
	}
	if len(raw) > simrunner.MaxRequestBytes {
		p := oapi.Problem{Title: "Content Too Large", Status: 413}
		detail := "Request body exceeds the 1 MB limit."
		p.Detail = &detail
		return oapi.RunSchematic413ApplicationProblemPlusJSONResponse(p), nil
	}
	model, payload, err := s.sim.ValidateAndEncode(raw)
	if err != nil {
		p := problem(400, err.Error(), nil)
		return oapi.RunSchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse{Title: p.Title, Status: 400, Detail: p.Detail},
		}, nil
	}
	events, stderr, err := s.sim.Execute(ctx, payload)
	if err != nil {
		detail := simrunner.SimulatorError(stderr, err)
		p := problem(500, detail, nil)
		return oapi.RunSchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
	}
	if len(events) == 0 {
		events, err = simrunner.GenerateDemoEvents(model)
		if err != nil {
			p := problem(500, "Unable to generate demo simulation events.", nil)
			return oapi.RunSchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
		}
	}
	items := make([]oapi.RunResult_Events_Item, 0, len(events))
	for _, rawEvent := range events {
		var item oapi.RunResult_Events_Item
		if err := json.Unmarshal(rawEvent, &item); err != nil {
			p := problem(500, "Simulator returned an invalid event.", nil)
			return oapi.RunSchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
		}
		items = append(items, item)
	}
	return oapi.RunSchematic200JSONResponse{
		Status: oapi.Completed,
		Events: items,
	}, nil
}

func (s *Server) VerifySchematic(ctx context.Context, req oapi.VerifySchematicRequestObject) (oapi.VerifySchematicResponseObject, error) {
	if s.sim == nil || s.sim.Binary == "" {
		p := problem(503, "Simulator CLI is not configured.", nil)
		return oapi.VerifySchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 503}, nil
	}
	if req.Body == nil {
		p := problem(400, "Request must include a schematic.", nil)
		return oapi.VerifySchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse{Title: p.Title, Status: 400, Detail: p.Detail},
		}, nil
	}
	raw, err := json.Marshal(req.Body.Schematic)
	if err != nil {
		p := problem(500, "Unable to encode schematic for simulator.", nil)
		return oapi.VerifySchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
	}
	if len(raw) > simrunner.MaxRequestBytes {
		p := oapi.Problem{Title: "Content Too Large", Status: 413}
		detail := "Request body exceeds the 1 MB limit."
		p.Detail = &detail
		return oapi.VerifySchematic413ApplicationProblemPlusJSONResponse(p), nil
	}
	_, payload, err := s.sim.ValidateAndEncode(raw)
	if err != nil {
		p := problem(400, err.Error(), nil)
		return oapi.VerifySchematic400ApplicationProblemPlusJSONResponse{
			ValidationFailedApplicationProblemPlusJSONResponse: oapi.ValidationFailedApplicationProblemPlusJSONResponse{Title: p.Title, Status: 400, Detail: p.Detail},
		}, nil
	}
	message, stderr, err := s.sim.ExecuteVerification(ctx, payload)
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 1 {
			// Verification failed: return 200 with valid=false to match Orbit contract.
			// Split stderr lines into errors.
			var errs []string
			for _, line := range splitLines(stderr) {
				line = trimErrorPrefix(line)
				if line != "" {
					errs = append(errs, line)
				}
			}
			return oapi.VerifySchematic200JSONResponse{
				Valid:  false,
				Errors: &errs,
			}, nil
		}
		detail := simrunner.SimulatorError(stderr, err)
		p := problem(500, detail, nil)
		return oapi.VerifySchematicdefaultApplicationProblemPlusJSONResponse{Body: p, StatusCode: 500}, nil
	}
	return oapi.VerifySchematic200JSONResponse{
		Valid:   true,
		Message: &message,
	}, nil
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			out = append(out, s[start:i])
			start = i + 1
		}
	}
	out = append(out, s[start:])
	return out
}

func trimErrorPrefix(s string) string {
	const prefix = "error: "
	if len(s) >= len(prefix) && s[:len(prefix)] == prefix {
		return s[len(prefix):]
	}
	// Trim whitespace and \r
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\t' || s[0] == '\r') {
		s = s[1:]
	}
	for len(s) > 0 && (s[len(s)-1] == ' ' || s[len(s)-1] == '\t' || s[len(s)-1] == '\r') {
		s = s[:len(s)-1]
	}
	return s
}
