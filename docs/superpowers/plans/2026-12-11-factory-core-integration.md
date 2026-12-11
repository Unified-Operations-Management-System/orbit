# factory_core Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking. Execution method supplied by requester: native, in-session, single turn.

**Goal:** Integrate the up-to-date `factory_core` (local `main`/`develop` @ `f8c85c1`, U1–U11 complete) into Orbit and add a founder-facing Simulation tab whose page hosts the factory_core simulation-view playground.

**Architecture:** Vendor factory_core's C++ core into `services/sim` (its CMake already aliases Orbit's `SIM_BUILD_TESTS`), vendor its Go validator/runner logic into Orbit's `services/api` as `internal/simdomain` + an NDJSON `CLIRunner` beside the existing file-based `simrunner.Runner`, expose `POST /simulation/runs|runs/estimate|verify` through the canonical `packages/api-spec` (regenerating Go + TS clients), and mount `@orbit/simulation-ui`'s `FactorySimulationEditor` on a new owner-only tab/page with an auth-injecting `fetchFn`.

**Tech Stack:** C++23/CMake/ctest, Go 1.x net/http + oapi-codegen strict server, OpenAPI 3.1 (redocly bundle), Next.js 16.4.1 App Router + React 19, Tailwind CSS v4, pnpm/Turbopack workspaces.

**Spec:** `docs/design/simulation-architecture.md` (Orbit-native FactoryDef path — see Global Constraints conflict note), requester brief in-session 2026-12-11.

## Global Constraints

- factory_core source of truth: `/home/william/projects/school/factory_core` @ `f8c85c1` (local `main` == `develop` == `origin/develop`).
- Orbit spec-first: hand-written YAML under `packages/api-spec/src/`, regenerate via root `Makefile` (`make gen`); never hand-edit `oapi.gen.go` / `schema.gen.ts` / `dist/openapi.yaml`.
- Schematic contract is duplicated upstream in four places (fc `openapi.yaml`, Go validator, TS `sim-view`, C++ parser); Orbit adds the canonical api-spec as a fifth copy — update together if the schematic changes.
- Fixed schematic facts: `schemaVersion "1.0"`, grid 128×128 zero-based, part types `source|processor|buffer|sink`, missing `delayTicks` defaults to 1.
- CLI exits: 0 ok, 1 verification diagnostics (→422), 2 malformed/usage (→422 only with structured `--diagnostics-json`, else 500).
- Run output budget 16 MiB: pre-flight estimate or actual output over budget → 413; request body limit is the global Orbit middleware limit.
- Browser calls the API same-origin via the `/api` rewrite in `apps/web/next.config.ts`; no CORS dependency for the playground.
- `FACTORY_SIMULATOR_CLI` env var names the absolute `factory_cli` path (factory_core convention); unset → simulation endpoints answer 503, the rest of the API is unaffected.
- Conflict recorded: `docs/design/simulation-architecture.md` defines a separate Orbit-native `FactoryDef` adapter path (OD-1…19, Q9 gate). This plan implements the requester's factory_core playground slice; the OD register remains unresolved for that path and is listed in the final report, not silently dropped.

## Review Focus

- Unknown part fields must survive spec → Go struct → JSON payload to the CLI (parts are `additionalProperties: true` at the edge, strictly validated by the ported Go validator + C++ parser).
- A 422 from verify/run must carry structured `errors[]` (frontend renders them and links `blockId` to the inspector); shape errors from Orbit's request validator return ProblemPlusJSON instead — frontend must still show a sensible message.
- Estimate endpoint must agree with the run pre-flight decision (same estimator, no CLI execution, works unconfigured).
- Demo fallback must never be presented as simulator output (`source: demo` labeling preserved end-to-end).
- Direct URL access to the simulation page by non-owner roles: nav hides it; API still requires authentication (owner-permission mapping is an unresolved decision, below).

---

### Task 1: Vendor C++ core into `services/sim`

**Files:**
- Replace: `services/sim/CMakeLists.txt`, `services/sim/src/**`, `services/sim/tests/**` (fc `core/` tree: `include/`, `src/`, `cli/`, `bench/`, `tests/`)
- Create: `testdata/schematics/*.json` (from factory_core `testdata/`)
- Keep: `services/sim/package.json`, `services/sim/turbo.json`

**Interfaces:**
- Produces: binary `services/sim/build/cli/factory_cli`; ctest suites `factory_*_test`.
- Consumes: factory_core @ `f8c85c1` `core/` verbatim (only root CMake `project()` name may stay `factory_core`).

- [x] **Step 1: Copy tree** — remove orbit kernel stub sources, copy fc `core/{include,src,cli,bench,tests}` + fc `testdata/` to repo-root `testdata/` (tests resolve `../../../testdata/schematics` from `services/sim/build/tests`, overridable via `FACTORY_TESTDATA_DIR`).
- [x] **Step 2: Configure + build** — `cmake -S services/sim -B services/sim/build -DSIM_BUILD_TESTS=ON && cmake --build services/sim/build`
- [x] **Step 3: Run suites** — `ctest --test-dir services/sim/build --output-on-failure` — all suites pass (orbit's single-shot `kernel_test.cpp` is superseded by fc suites; record in commit message).

### Task 2: Port Go validator + NDJSON runner (TDD)

**Files:**
- Create: `services/api/internal/simdomain/{types,schematic,scenario,diagnostics,events,demo}.go` (+ upstream `*_test.go`)
- Create: `services/api/internal/simrunner/cli_runner.go` (+ `cli_runner_test.go`, `estimate.go` port)
- Keep: existing `services/api/internal/simrunner/runner.go` untouched (architecture-doc file contract)

**Interfaces:**
- Produces: `simdomain.Schematic`, `simdomain.Scenario`, `ValidateSchematicFields([]byte) error`, `ValidateSchematic(Schematic) error`, `ValidateScenario(raw, blockIDs, processorBlockIDs)`, `DiagnosticsFromStderr(string) []Diagnostic`, `Diagnostic{Severity,Path,Message,BlockID}`, `GenerateDemoEvents(Schematic)`.
- Produces: `simrunner.NewCLIRunner(cliPath string, timeout time.Duration) *CLIRunner`, `(*CLIRunner).Configured() bool`, `Execute(ctx, payload) ([]json.RawMessage, string, error)`, `ExecuteVerification(ctx, payload) (string, string, error)`, `EstimateOutputBytes(model, scen) int64`, `MaxOutputBytes`, `ErrOutputTooLarge` — ported from fc `backend/internal/{simdomain,simrunner}` with package-internal references adjusted.

- [x] **Step 1: Write failing runner test** — fake CLI shell script recording stdin + emitting canned NDJSON; assert payload forwarded verbatim with `--layout-stdin --diagnostics-json`, events parsed, oversized output → `ErrOutputTooLarge`. Run: fails (type missing).
- [x] **Step 2: Port simdomain** (verbatim logic from fc @ `f8c85c1`, incl. its tests) — `go test ./internal/simdomain/...` passes.
- [x] **Step 3: Implement CLIRunner + estimate** — port fc `simrunner/{runner,events,estimate}.go` into `cli_runner.go`/`estimate.go` adapted to `CLIRunner`.
- [x] **Step 4: Run** `go test ./internal/simrunner/... ./internal/simdomain/...` — pass.

### Task 3: API spec + generated clients

**Files:**
- Create: `packages/api-spec/src/paths/simulation/{runs,estimate,verify}.yaml`
- Create: `packages/api-spec/src/components/schemas/simulation/{Schematic,Block,Connection,FactoryPart,SourcePart,ProcessorPart,BufferPart,SinkPart,Scenario,ScenarioOrder,ScenarioCalendar,CalendarWindow,RunSchematicRequest,VerifySchematicRequest,RunResult,SimulationEvent,VerificationResult,Diagnostic,EstimateResult}.yaml`
- Modify: `packages/api-spec/src/openapi.yaml` (tag + 3 paths)
- Regenerate: `packages/api-spec/dist/openapi.yaml`, `services/api/internal/oapi/oapi.gen.go`, `packages/api-client/src/schema.gen.ts`

**Interfaces:**
- Consumes: fc `backend/openapi.yaml` schemas @ `f8c85c1` (payloads left free-form objects; event `type` enum of the 15 fc types).
- Produces: operations `runSchematic`, `estimateSimulationRun`, `verifySchematic`.

- [x] **Step 1: Write YAML** mirroring fc schemas with Orbit split-file conventions (`additionalProperties: false` except `FactoryPart` variants' payload fields via free-form part objects and event `payload`).
- [x] **Step 2: Regenerate** — `make gen` (spec-bundle → gen-go → gen-ts); commit generated outputs; verify no drift by re-running `make gen` clean.

### Task 4: Go handlers + wiring (TDD)

**Files:**
- Create: `services/api/internal/server/simulation.go`, `services/api/internal/server/simulation_test.go`
- Modify: `services/api/internal/server/server.go` (field + `WithSimulationRunner` option)
- Modify: `services/api/internal/app/app.go` (construct runner from `FACTORY_SIMULATOR_CLI`, timeout 120s default)

**Interfaces:**
- Consumes: Task 2 `CLIRunner`/`simdomain`; Task 3 generated `oapi` types (`RunSchematic`, `EstimateSimulationRun`, `VerifySchematic` request/response objects).
- Produces: `POST /simulation/runs` → `RunResult{status,source,events}` (413 over budget, 422 structured diagnostics, 503 unconfigured); `POST /simulation/runs/estimate` → `{estimatedBytes,budgetBytes}`; `POST /simulation/verify` → `VerificationResult`.

- [x] **Step 1: Write failing tests** — httptest through the strict handler with fake CLI: run happy path (unknown part field forwarded), verify 422 diagnostics, estimate over-budget 413, unconfigured 503. Run: fails (handlers missing / interface unimplemented).
- [x] **Step 2: Implement handlers** mirroring fc `backend/main.go` `run`/`verify`/`estimate` decode+execute flow (strict schematic marshal → `simdomain` validation → bare-schematic or `{schematic,scenario}` envelope payload → CLI → demo fallback only on empty stream).
- [x] **Step 3: Run** `go test ./internal/server/... ./internal/app/...` — pass.

### Task 5: Frontend packages + playground page

**Files:**
- Create: `packages/sim-view/**`, `packages/simulation-ui/**` (from fc `frontend/packages/*`, incl. tests + `tokens.css`; exports switched to `src` JIT entries to match Orbit's api-client pattern)
- Create: `apps/web/app/(dashboard)/production/simulation/page.tsx`
- Create: `apps/web/features/production/components/simulation-playground.tsx` (`"use client"` wrapper)
- Modify: `apps/web/components/app-shell/nav-items.ts` (Simulation tab, owner-only), `apps/web/next.config.ts` (`transpilePackages`), `apps/web/app/globals.css` (tokens import + `@source`), `apps/web/package.json` (`@orbit/simulation-ui` dep), `pnpm-lock.yaml` via `pnpm install`

**Interfaces:**
- Consumes: `FactorySimulationEditor` props `{runEndpoint, verifyEndpoint, fetchFn, storageKeyPrefix}`; Orbit `authHeaders(role)` + `/api` rewrite base.
- Produces: route `/production/simulation` rendering the playground inside `DashboardPage`/`PageHeader`.

- [x] **Step 1: Copy packages**, switch `exports["."]` to `./src/index.ts(x)`, keep `tokens.css` subpath; `pnpm install`.
- [x] **Step 2: Wire web app** (nav, config, CSS, page, wrapper with owner-role guard + auth `fetchFn`, endpoints `/api/simulation/runs|verify`, `storageKeyPrefix "orbit-simulation:"`).
- [x] **Step 3: Package tests** — `pnpm --filter @orbit/sim-view test --filter @orbit/simulation-ui test` (or turbo equivalents) pass.

### Task 6: Packaging + verification

**Files:**
- Modify (if context permits): `services/api/Dockerfile`, `compose.yaml` (build `factory_cli`, set `FACTORY_SIMULATOR_CLI`)

- [x] **Step 1: Verification (primary)** — `ctest --test-dir services/sim/build --output-on-failure` and `pnpm --filter web typecheck` (+ Go tests from Task 4 if web typecheck is clean enough to be primary).
- [x] **Step 2: Report** — changed areas, evidence commands/outputs, unresolved contract decisions (Q9/OD register, schematic-vs-FactoryDef duality, payload typing depth, owner permission action, Docker image verification status).
