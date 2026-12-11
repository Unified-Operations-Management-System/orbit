// Package app assembles the HTTP stack: CORS → body limit → contract
// validation → generated router → handlers.
package app

import (
	"database/sql"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	costapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/app"
	costinfra "github.com/Unified-Operations-Management-System/orbit/services/api/internal/cost/infra"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	hrapp "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/app"
	hrinfra "github.com/Unified-Operations-Management-System/orbit/services/api/internal/hr/infra"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/httpx"
	oam "github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/app"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/infra"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oapi"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/server"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/simrunner"
)

// NewHandler returns the full API handler over an open, migrated database (see
// db.Setup). allowedOrigins is a comma-separated list of browser origins allowed
// to call the API cross-origin. In development sessions and dev:<role> tokens
// both work; in production only sessions do.
func NewHandler(allowedOrigins string, conn *sql.DB, env db.Env) (http.Handler, error) {
	// Organization and Access Management: members in SQLite, opaque sessions and,
	// in development, dev:<role> tokens.
	clock := oam.SystemClock{}
	members := infra.NewSQLiteMemberRepository(conn)
	sessions := infra.NewSQLiteSessionStore(conn)
	sessionAuth := infra.NewSessionAuthenticator(sessions, members, infra.DemoOrg, clock)
	var auth oam.Authenticator = sessionAuth
	if env == db.Dev {
		auth = infra.NewChainAuthenticator(sessionAuth, infra.NewDevAuthenticator(members, infra.DemoOrg))
	}
	authService := oam.NewAuthService(oam.AuthDeps{
		Members:     members,
		Credentials: infra.NewSQLiteCredentialStore(conn),
		Sessions:    sessions,
		Policies:    infra.NewSQLitePolicyStore(conn),
		Badges:      infra.NewSQLiteBadgeStore(conn),
		Devices:     infra.NewSQLiteKioskDeviceStore(conn),
		Audit:       infra.NewSQLiteAuditLog(conn),
		Tx:          infra.SQLiteTx{DB: conn},
		Hasher:      infra.NewBcryptHasher(infra.BcryptCost),
		Tokens:      infra.NewTokenGenerator(),
		Clock:       clock,
		NewID:       infra.NewIDGenerator(),
		Org:         infra.DemoOrg,
		Limiter:     oam.DefaultSignInLimiter(clock),
	})
	memberService := oam.NewMemberService(oam.Deps{
		Members:     members,
		Permissions: infra.NewSQLitePermissionRepository(conn),
		Audit:       infra.NewSQLiteAuditLog(conn),
		Tx:          infra.SQLiteTx{DB: conn},
		Mailer:      infra.NewLogMailer(slog.Default(), env == db.Dev),
		Clock:       clock,
		NewID:       infra.NewIDGenerator(),
		Invites:     infra.NewSQLiteInviteRepository(conn),
		NewToken:    infra.NewInviteTokenGenerator(),
		Credentials: authService,
		Sessions:    sessions,
	})
	teamService := oam.NewTeamService(infra.NewSQLiteTeamRepository(conn), members)

	// HR Management: schedules, time and attendance and corrections over the same database.
	hrStore := hrinfra.NewStore(conn)
	hrService := hrapp.NewService(hrapp.Deps{
		Shifts: hrStore.Shifts(), TimeOff: hrStore.TimeOff(), Availability: hrStore.Availability(), Swaps: hrStore.Swaps(), Payroll: hrStore.Payroll(), Entries: hrStore.Entries(), Corrections: hrStore.Corrections(),
		Periods: hrStore.Periods(), Settings: hrStore.Settings(), People: hrStore.People(),
		Tx: hrinfra.Tx{DB: conn}, Clock: clock, NewID: hrinfra.NewID,
	})

	// Cost Analytics: purchase orders, shipment charges and landed cost, gated by the
	// costs.view row of the same roles matrix OAM edits.
	costStore := costinfra.NewStore(conn)
	costService := costapp.NewService(costapp.Deps{
		Catalog: costStore.Catalog(), Orders: costStore.Orders(), Shipments: costStore.Shipments(),
		Permissions: infra.NewSQLitePermissionRepository(conn), Tx: costinfra.Tx{DB: conn}, Clock: clock, NewID: costinfra.NewID,
	})

	// Factory simulation (Process playground): the vendored factory_cli
	// binary. Unset FACTORY_SIMULATOR_CLI leaves the simulation
	// endpoints answering 503; the rest of the API is unaffected.
	simCLI := simulationRunner()

	strict := oapi.NewStrictHandlerWithOptions(server.New(memberService, teamService, authService, hrService, costService, server.WithHealthPinger(conn), server.WithSimulationRunner(simCLI)), nil, oapi.StrictHTTPServerOptions{
		RequestErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			detail := err.Error()
			// Raw encoding/json type errors leak Go struct field names
			// (e.g. float32 decode failures); answer generically.
			if strings.Contains(detail, "cannot unmarshal") {
				detail = "invalid request body"
			}
			httpx.WriteProblem(w, http.StatusUnprocessableEntity, detail, nil)
		},
		ResponseErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			slog.ErrorContext(r.Context(), "handler error", "err", err, "path", r.URL.Path)
			httpx.WriteProblem(w, http.StatusInternalServerError, "internal error", nil)
		},
	})

	api := oapi.HandlerWithOptions(strict, oapi.StdHTTPServerOptions{
		BaseRouter: http.NewServeMux(),
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			httpx.WriteProblem(w, http.StatusUnprocessableEntity, err.Error(), nil)
		},
	})

	// Two copies of the embedded spec: the validator mutates its copy.
	validationSpec, err := oapi.GetSwagger()
	if err != nil {
		return nil, fmt.Errorf("load embedded spec: %w", err)
	}
	docsSpec, err := oapi.GetSwagger()
	if err != nil {
		return nil, fmt.Errorf("load embedded spec: %w", err)
	}

	mux := http.NewServeMux()
	mux.Handle("GET /openapi.json", httpx.SpecHandler(docsSpec))
	mux.Handle("GET /docs", httpx.DocsHandler())
	mux.Handle("/", httpx.RequestValidator(validationSpec)(server.Authenticate(auth)(api)))

	// The body limit sits inside CORS (so preflights still short-circuit there)
	// but ahead of the validator, covering unauthenticated endpoints too.
	return httpx.CORS(allowedOrigins, httpx.LimitBody(mux)), nil
}

// simulationRunner builds the factory_cli runner from
// FACTORY_SIMULATOR_CLI. A set-but-unresolvable path (missing, a
// directory, or not executable) logs a warning and yields an
// unconfigured runner, so simulation endpoints answer the documented
// 503 instead of failing per-request at exec time.
func simulationRunner() *simrunner.CLIRunner {
	cliPath := os.Getenv("FACTORY_SIMULATOR_CLI")
	if cliPath != "" {
		info, err := os.Stat(cliPath)
		switch {
		case err != nil:
			slog.Warn("FACTORY_SIMULATOR_CLI is not resolvable; simulation endpoints disabled", "path", cliPath, "err", err)
			cliPath = ""
		case info.IsDir() || info.Mode()&0o111 == 0:
			slog.Warn("FACTORY_SIMULATOR_CLI is not an executable file; simulation endpoints disabled", "path", cliPath)
			cliPath = ""
		}
	}
	return simrunner.NewCLIRunner(cliPath, 120*time.Second)
}
