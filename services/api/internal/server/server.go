// Package server implements the handlers declared by the OpenAPI contract.
//
// The method set is generated (oapi.StrictServerInterface): when someone adds an
// operation to packages/api-spec and regenerates, this package stops compiling
// until the new handler exists. Request bodies and params arrive already
// validated against the spec (see internal/httpx.RequestValidator).
package server

import (
	"context"
	"net/http"
	"time"

	costapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/app"
	hrapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
)

type Server struct {
	store        *store
	members      *app.MemberService
	teams        *app.TeamService
	auth         *app.AuthService
	hr           *hrapp.Service
	cost         *costapp.Service
	healthPinger Pinger
	simRunner    *simrunner.CLIRunner
}

// Compile-time check that every operation in the spec is implemented.
var _ oapi.StrictServerInterface = (*Server)(nil)

// Pinger verifies that a dependency the API needs is reachable. *sql.DB
// satisfies it, so production wiring passes the database directly.
type Pinger interface {
	PingContext(ctx context.Context) error
}

// Option configures a Server beyond its services.
type Option func(*Server)

// WithHealthPinger makes GetHealth verify readiness by pinging p (the
// database in production wiring) instead of answering unconditionally.
func WithHealthPinger(p Pinger) Option {
	return func(s *Server) { s.healthPinger = p }
}

// WithSimulationRunner enables the factory simulation endpoints backed
// by the factory_cli binary at the runner's configured path. Without
// it (or with an unconfigured runner) those endpoints answer 503.
func WithSimulationRunner(r *simrunner.CLIRunner) Option {
	return func(s *Server) { s.simRunner = r }
}

func New(members *app.MemberService, teams *app.TeamService, auth *app.AuthService, hr *hrapp.Service, cost *costapp.Service, opts ...Option) *Server {
	s := &Server{store: newStore(), members: members, teams: teams, auth: auth, hr: hr, cost: cost}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// healthPingTimeout bounds the readiness ping so a wedged database cannot
// hang health checks.
const healthPingTimeout = 2 * time.Second

func (s *Server) GetHealth(ctx context.Context, _ oapi.GetHealthRequestObject) (oapi.GetHealthResponseObject, error) {
	if s.healthPinger == nil {
		return healthUnavailable(), nil
	}
	pingCtx, cancel := context.WithTimeout(ctx, healthPingTimeout)
	defer cancel()
	if err := s.healthPinger.PingContext(pingCtx); err != nil {
		return healthUnavailable(), nil
	}
	return oapi.GetHealth200JSONResponse{Status: oapi.Ok}, nil
}

func healthUnavailable() oapi.GetHealth503ApplicationProblemPlusJSONResponse {
	detail := "database unavailable"
	return oapi.GetHealth503ApplicationProblemPlusJSONResponse{
		Title:  http.StatusText(http.StatusServiceUnavailable),
		Status: http.StatusServiceUnavailable,
		Detail: &detail,
	}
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
