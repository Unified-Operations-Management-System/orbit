---
title: Orbit V1 Release Readiness - Plan
type: feat
date: 2026-12-11
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Orbit V1 Release Readiness - Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Take Orbit from the audit verdict "not release-ready" to a taggable v1 in which a fresh prod deployment is sign-inable, every in-scope functional area either works end to end or is explicitly descoped and honestly labelled, and CI/governance actually gate merges.

**Architecture:** Spec-first, phased by domain ownership. Each phase lands as its own PR group reviewed by that area's champion/code owners, gated by recorded team decisions where the audit left product forks open. The Go API remains the only enforcement authority; web and mobile stay thin clients of the generated contract.

**Tech Stack:** Go 1.27 (`net/http`, oapi-codegen strict server, SQLite via `modernc.org/sqlite`), Next.js 16.4.1 / React 19, Expo SDK 57 / React Native 0.86, OpenAPI 3.1 split spec + Redocly + oasdiff, pnpm 12 workspaces + Turborepo, C++23 sim kernel, Docker Compose, GitHub Actions.

**Spec:** Previous-session Orbit v1 release-readiness audit (2026-12-11; blockers, significant risks, and open questions are the scope source for this plan), grounded in `README.md` (roadmap, deployment, repository setup), `packages/api-spec/README.md` (spec-first and breaking-change policy), `services/api/README.md` (database, migrations, seeds), `apps/web/README.md` (domain layout, permission rules), and `docs/design/README.md`.

## Global Constraints

- The OpenAPI contract in `packages/api-spec/src/` is the single source of truth. Every API change starts there, then `pnpm gen`, then handlers, then clients. Commit `packages/api-spec/dist/openapi.yaml`, `services/api/internal/oapi/oapi.gen.go`, and `packages/api-client/src/schema.gen.ts` together; CI fails if they drift.
- Never edit a merged migration. New tables/columns arrive only via `pnpm db:new <area> <what>` with `<yyyymmddhhmm>_<area>_<what>.sql` names, one area prefix per table, UTC RFC 3339 text times.
- `ORBIT_ENV` is required and explicit (`dev` or `prod`); unset fails closed. Prod never enables the dev authenticator, dev tokens, or demo credentials.
- Breaking API changes follow the repo policy: additive first, deprecate, ship clients, then remove under the `api-breaking-change` label. Check with `pnpm api:breaking` before every contract PR.
- Toolchains are pinned by `mise.toml` (Go 1.27, Node 24, pnpm 12.11.2). Run repo commands from the root with pnpm/Turborepo, never per-package ad-hoc installs; mobile dependencies only via `npx expo install` from `apps/mobile`.
- Server-side code stays on the server in web (`services/api` enforces all permissions; role-based UI hiding is UX only). Every signed-in web screen is a `DashboardPage`; no window scroll (`apps/web/README.md` rules 6–8).
- Verify with the documented commands: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm gen && pnpm turbo run lint typecheck test build` before pushing. Report exact commands and observed output per unit.

## Review Focus

- A prod process pointed at a dev-seeded or previously-created empty prod database file: must refuse or bootstrap correctly, never silently keep demo users or an empty org (covered in U1, U3).
- An owner edits the permission matrix to deny a role, then that role performs the HR action anyway: must actually deny, or the matrix rows must not exist (covered in U6).
- Payroll runs while punches are flagged `NeedsReview`, and clock-out/correction approval lands after the period closes: statements must not silently desync from timecards (covered in U7).
- Invite and password-reset tokens that are expired, replayed, or presented across organizations: must fail generically, hash-only at rest, single-use (covered in U5).
- A shipment recorded against a draft PO, or with items/exchange rates that do not exist yet: must fail with an actionable error, not a dead end (covered in U8, U17, U18).

---

## Goal Capsule

- **Objective:** A fresh `ORBIT_ENV=prod` deployment can be signed into by a real owner, every v1 functional area works or is honestly descoped, and merges to the release branch are gated by green CI and owning-team review.
- **Means:** Phased, decision-gated units U1–U15 in eight PR groups (KTD1, KTD5).
- **Authority:** On product behavior the Requirements below win; on mechanism the Key Technical Decisions win; units override neither.
- **Stop conditions:** Do not start a decision-gated unit until its Open Question is recorded as decided in U2 — except that U12 may start before Q16 is decided, with its dashboard design/implementation waiting until Q16 is recorded. Do not tag v1 while any in-scope unit is blocked or any "descoped" area still presents placeholder UI as working.
- **Execution profile:** Several PRs, grouped by phase. Separate PRs are justified because each group needs a different champion/code-owner approver (`README.md` solution table, `.github/CODEOWNERS` intent) and several groups cannot start until U2 decisions land. One creator per shared artifact: contract changes are created by the unit that owns the endpoint; migrations by the owning area unit.
- **Priority order (review decision, 2026-12-11):** Stability, authentication/security, and architecture — including the future simulation design (U10 definitions-first step) — come before feature completeness. Execute U1, then the auth/security core (U2 auth-relevant decisions, U3 bootstrap credentials, U5, U6, U14, and U15's CI/Docker proof), then U10's definitions; feature units (U7 mechanism choice beyond the invariant, U8/U16–U19, U9, U11, U12) wait behind them unless the team records otherwise. Do not fix features ahead of this order.
- **Who finishes:** The implementing agent lands code and evidence per unit; each PR needs its domain review; a maintainer with GitHub admin rights completes the settings-only parts of U2/U15 and reports them as done outside the repo diff.

---

## Product Contract

### Summary

This plan sequences the audit's twelve blockers and significant risks into reviewable phases: land the audit hardening already in the working tree, record the open product decisions, make prod bootstrap identity work, then fix RBAC truth, payroll integrity, reference-data lifecycles, and the missing functional areas — or descope them explicitly — before release configuration and CI completion.

### Problem Frame

The audit found a working dev-seeded demo wrapped around a prod path that cannot be used: every prod seed folder is empty, the organization is hard-coded to the demo org, invites cannot be delivered in prod, and a fresh prod database contains zero organizations and zero members (verified). Two roadmap functional areas (inventory/barcode, process/simulation) are placeholder pages with no API, company registration saves nothing, and the web dashboard presents fabricated data. Identity and payroll semantics also diverge from what the UI and audit log claim: HR ignores the editable permission matrix, and payroll pays flagged punches while period locks are bypassable. Finally, the safety net is partly theatrical — CODEOWNERS are placeholders, branch protection is unset, web/mobile have no tests, and the C++ sim's test task passed with zero tests. The audit turn already landed the small fail-closed fixes (image defaults, seed env guard, contract drift, real sim kernel test); this plan covers everything that remains.

### Requirements

**Release foundation**

- R1. A fresh prod database is usable: an owner can sign in with a real credential without dev tokens or demo passwords, and pointing prod at a dev-seeded file refuses to start.
- R2. Deployment defaults cannot silently select the demo posture: Compose, images, and documented commands agree on which env/seed a deployment gets, and demo credentials are not the path into prod.
- R3. Merge governance is real: CODEOWNERS name actual reviewers per area, required checks and the `api-breaking-change` label exist, and the README setup checklist reflects reality.

**Identity and access**

- R4. Invitation delivery works in prod: invite and resend actually reach the invitee through a configured mailer, with honest success/failure signalling instead of false 201s.
- R5. Members can recover access: a password-reset flow exists, and accepting an invite never leaves an approved member permanently credential-less.
- R6. There is one RBAC source of truth: either the server enforces the editable permission matrix everywhere it is presented, or unpresented-by-server rows are removed from spec, UI, and audit text.
- R7. Sessions respect later revocations: role, policy, badge, and device changes take effect on existing sessions within the documented policy, and session TTL has a ceiling.

**HR, payroll, and reference data**

- R8. Payroll integrity: flagged punches, period locks, and correction approvals cannot silently desync pay statements from timecards after a payroll run.
- R9. Reference data has lifecycles or is explicitly out of scope: teams/assignments, pay periods, items, exchange rates, recoverable taxes, and draft-PO opening either gain create/open operations or v1 documents seed-only operation as an accepted constraint.
- R10. HR edge cases follow the recorded decision: overnight-shift handling and swap-request visibility behave as decided, not as accidental code artifacts.

**Product completeness**

- R11. Inventory/barcode tracking works end to end for v1 scope, or the area is descoped and its placeholder UI removed or relabelled in the release.
- R12. Process configuration/simulation works end to end for v1 scope, or is descoped the same way, with the orphaned root factory spec and unwired runner resolved either way.
- R13. Company registration and company profile persist through the API for v1 scope, or their prototype UI is removed from the release surface.
- R14. Dashboards show real data: home screens derive from API data, web clock-in calls the real HR clock endpoints, and mock datasets are deleted.

**API and client hygiene**

- R15. No unauthenticated demo surface ships: `/todos` is removed, authenticated, or formally deprecated per the breaking-change policy before tagging.
- R16. The contract stays the truth: every behavior the handlers implement (status codes, constraints) is declared in the spec, and generated artifacts are committed in sync.

**Mobile, deployment, and CI**

- R17. Mobile release configuration is real: owned bundle ID/package, real https API URLs per EAS profile, working submit configuration, and a recorded OTA/update strategy.
- R18. Deployment exposure matches policy: docs/spec exposure, health readiness, transport limits, and trusted-proxy configuration behave as decided and documented.
- R19. CI proves what owners claim: web/mobile have executable test tasks, Docker images are built in CI, and the sim toolchain and oasdiff versions are pinned consistently.

### Actors

- A1. Owner — runs the company, manages members/roles, sees cost analytics.
- A2. Supervisor — schedules, reviews time, receives stock.
- A3. Employee — clocks in/out, requests time off/swaps, views pay.
- A4. HR Admin — payroll-facing HR views.
- A5. Operator/developer — deploys images, sets env/seeds, watches CI.

### Key Flows

- F1. Prod first sign-in: operator starts a fresh prod database → seeded/provisioned owner signs in with rotated credentials → lands on a real-data home. Covers R1, R14.
- F2. Invite to working account: owner invites → mailer delivers → invitee accepts and sets password → owner approves → member signs in (or resets password later). Covers R4, R5, R6.
- F3. Clock to payroll: employee clocks → supervisor reviews/corrects → payroll runs over the decided set of punches → statements match timecards. Covers R6, R8, R10.
- F4. Purchase to landed cost: draft PO is opened → shipment + charges recorded → landed cost computed. Covers R9.
- F5. Scan to stock: worker scans a barcode → item identified → stock view updates. Covers R11 (only if in scope).
- F6. Design to simulation run: owner saves a factory design → publishes → runs simulation → views trace/summary. Covers R12 (only if in scope).

### Acceptance Examples

- AE1. Given a database file seeded under `dev`, when the API starts with `ORBIT_ENV=prod` against it, then startup fails naming the seeded env. Covers R1.
- AE2. Given the owner removes Supervisors from `schedules.publish`, when a supervisor tries to publish, then the API returns 403 and the audit summary matches reality. Covers R6.
- AE3. Given a punch flagged `NeedsReview` in a closed period, when payroll runs, then the statement equals exactly the counted punch set the Q6 (payroll/clock rules) decision names, the closed statement is immutable thereafter, and every post-close clock-out or correction appears either as a rejection or as a labelled supplemental adjustment in the next run — never as a silent edit to closed-period hours. Covers R8.
- AE4. Given an expired or replayed invite/reset token, when presented, then the response is the generic failure used for unknown tokens. Covers R4, R5.

### Success Criteria

- A fresh prod deployment (new volume) reaches a signed-in owner home with real data, proven by a recorded smoke run.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` all pass, with the sim suite running at least one real test.
- Every prod endpoint requires authentication except sign-in, invite acceptance, password reset, methods lookup, and health — verified by the contract-test/auth matrix (U14).
- The tag criteria instantiate the recorded Q1 (release target) outcome: descope arms, fallback arms (such as a manual-link invite fallback), and PR8 external evidence count toward the tag only where that target explicitly permits them — a demo target tags on the core units with PR8 externals descoped or labelled, a real-customer target keeps the full PR8 evidence list. No placeholder page presents itself as working in any target.

### Scope Boundaries

- In scope: audit Blockers 1–12 and the significant risks listed in the audit (session lifecycle, docs/health exposure, transport limits, HR audit trail, overnight shifts, swap visibility, mobile release config, CI completeness).
- Out of scope: building the 2027 roadmap (offline sync Iteration 18, QuickBooks Iteration 17, Kubernetes hosting) beyond recording the decision not to.
- The audit-turn fixes already in the working tree (image env defaults, `.dockerignore`, seed env guard, 429/minLength contract fixes, web prod token fallback, real sim kernel test, root `generate` script) are baseline, landed by U1 — not re-planned below.

#### Deferred to Follow-Up Work

- Offline queueing/persistence for mobile mutations (Roadmap Iteration 18).
- QuickBooks integration and Kubernetes deployment (Roadmap Iteration 17; `README.md` deployment section).
- Design-token contrast check Turbo input hashing across packages; dead health-badge/week mock components; `/design` public page intent; `engines.node` floor vs. Node 24 pin; mobile TypeScript 6 vs. web 5 split; ID-generator panics; inactive-member timing oracle. None blocks v1; revisit after tagging.

### Dependencies

- U2 decisions gate U3–U14 as marked per unit (U15 depends only on U1). Nothing decision-gated should be started on assumed answers. Exception: U12 may start before Q16 is decided, but its dashboard design/implementation waits until Q16 is recorded.

### Open Questions

Each entry states the decision needed, what depends on it, and the options as framed by the audit. This plan does not choose among them.

- Q1. Release target: isolated dev-seed professor demo, prod-seed demo on the release branch, or real customer production? Blocks U2, U3, U14. Determines whether demo credentials may exist anywhere near the release.
- Q2. Prod bootstrap model: replicate the demo dataset as prod seed with rotated credentials, or refactor `DemoOrg` hard-coding into real tenancy plus first-owner provisioning? Blocks U3, U11. The recorded outcome must state the tagged build's supported tenant count and, on the seed-replication arm, the named trigger and data-migration path for later tenancy refactoring; it must also name who owns/rotates seeded credential material and how the credential is generated and delivered (see U3). Q1+Q2 are recorded as one coherent pair: seed-replication coheres only under a demo-family target, first-owner tenancy provisioning only under a real-production target. On the tenancy arm the Q2 outcome must also name how a caller's organization is resolved at sign-in/methods time (global email lookup vs. organization supplied in the request — each has different spec and methods-lookup consequences) and the first-owner provisioning path independent of U11.
- Q3. Who owns GitHub settings (CODEOWNERS identities/teams, branch protection, `api-breaking-change` label)? Blocks U2 completion evidence. Options are the real GitHub identities for the four named champions (usernames/teams are not in the repo).
- Q4. Email provider and link base URL for invites; is password reset in v1 scope? Blocks U5. Options: SMTP service, hosted transactional API, or documented manual-link fallback for the demo.
- Q5. RBAC source of truth: wire HR to the matrix rows (`schedules.publish`, `timecards.approve`, `shift.clock`, `company.edit`), or delete those rows and document hard-coded role rules as policy? Blocks U6, U11.
- Q6. Payroll/clock integrity rules: do `NeedsReview` punches block payroll until cleared, get excluded with a report, or get paid? Does the period lock bind clock-out and correction approval after a run, or do post-close changes land as labelled supplemental adjustments in the next run (closed statements never edited)? Are statements labelled simulated in v1? Blocks U7.
- Q7. Is seed-only reference data an accepted v1 constraint, or must CRUD land for teams, pay periods, items, exchange rates, taxes, and draft-PO opening? Blocks U8 and U16–U19 (each per its own sub-decision); partially gates U9.
- Q8. Inventory scope and item model: is barcode stock tracking in v1, and does it reuse cost items or introduce its own item/stock tables? The build arm is selectable only with a recorded named v1 user, the workflow that fails without it, and the launch consequence; the outcome must also record scan direction/mode (receive vs. issue), quantity and duplicate-scan handling, correction/undo, and manual entry for damaged labels. Blocks U9.
- Q9. Simulation scope: build the factory/run flow for v1 (fold root spec in, wire runner, package the binary), or descope simulation to kernel-only? The build arm is selectable only with a recorded named v1 user, the workflow that fails without it, and the launch consequence; the outcome must also record the design-editor interaction (generated form, graph builder, or raw JSON editing), validation-error presentation, draft-vs-published distinction, and run-result display. Blocks U10.
- Q10. Registration scope: self-serve company creation in v1, or invite-into-seeded-company only with registration UI removed? Blocks U11 (with Q2).
- Q11. Compose default: keep dev-default with loud warnings, or invert so the documented docker path defaults to prod behind an explicit dev flag? Blocks U2/U14.
- Q12. Exposure policy: public `/docs` + `/openapi.json` in prod or gated? Should `/health` verify DB readiness? What terminates TLS, and is SQLite single-replica an accepted v1 topology? Blocks U14.
- Q13. HR edge cases: overnight shifts supported? Swap recipients notified and able to see incoming requests? Blocks U7/U8 scope.
- Q14. Mobile identities and hosting: real bundle ID/package owner, production API hostname, App Store Connect / Play Console accounts, OTA strategy? Blocks U13.
- Q15. Web session storage: keep localStorage tokens, or move to httpOnly cookies (larger web-auth rework)? Blocks U14 scope.
- Q16. Dashboard data: new aggregate endpoint(s) in the spec, or client-side composition of existing endpoints? Blocks U12 design, not its start.
- Q17. Todos fate: remove the demo endpoints/feature entirely (breaking vs. `main`, label process), protect them with authentication, or formally deprecate? Blocks U4.

### Sources

- Audit (this conversation, 2026-12-11): blocker/risk inventory with file-level evidence; live probes (prod 401 on `dev:owner`, `/todos` 200 unauthenticated, empty fresh prod DB counts).
- `README.md` roadmap Iterations 1–13 and "Repository setup still to do"; `packages/api-spec/README.md` breaking-change policy; `services/api/README.md` seed-once and migration rules; `apps/web/README.md` permission rule 7 and dashboard rule 8.
- External (checked during audit via Context7/Exa): Next.js 16 rewrites are build-time and Cache Components prerender rules; Expo requires unique owned bundle IDs/packages and real https API URLs for production EAS builds.

---

## Planning Contract

### Key Technical Decisions

- KTD1. Decision-gated sequencing. U2 records Q1–Q17 outcomes first; gated units implement only the decided arm. Rationale: half the audit blockers are product forks, and building the wrong arm (tenancy refactor vs. seed replication, matrix wiring vs. row deletion) is the expensive failure mode.
- KTD2. Spec-first per unit. Contract changes land in `packages/api-spec/src/`, regenerate with `pnpm gen`, implement handlers until the Go build is green, then clients. Rationale: it is the repo's stated workflow and CI already enforces committed artifacts.
- KTD3. Migrations and seeds are append-only, and seed-once is a deployment fact. New `pnpm db:new` migrations only; prod seed SQL loads only into a never-seeded file, so U3 must ship with fresh-volume instructions and the env-mismatch guard (landed in U1) stays the protection against cross-env reuse. Rationale: matches `services/api/internal/db` behavior and the merged-migration rule.
- KTD4. The server enforces; clients only hint. RBAC work (U6) wires server checks first, then aligns web/mobile gating to the matrix. Rationale: `apps/web/README.md` rule 7 and the audit's deep-link findings.
- KTD5. Phased PRs by owning area. Groups below follow the champion/code-owner areas in `README.md`; each shared artifact (spec paths, migrations, generated clients) has exactly one creating unit. Rationale: reviewability and the repo's per-area ownership model.
- KTD6. Baseline first. The uncommitted audit-turn fixes are landed and verified as U1 before any unit builds on them. Rationale: U3–U15 all assume the seed guard, image defaults, and synchronized contract already in tree.

### High-Level Technical Design

Phase and decision dependency shape. Units inside a PR group may be built ahead of earlier merges when their `Waits on:` line says merge order only; decision waits block the start.

```mermaid
flowchart TB
  U1[U1 Baseline audit fixes] --> U2[U2 Decisions, governance, defaults]
  U2 --> U3[U3 Prod bootstrap and seed]
  U2 --> U4[U4 Todos fate]
  U2 --> U5[U5 Invite mail and reset]
  U2 --> U6[U6 RBAC source of truth]
  U3 --> U11[U11 Registration and profile]
  U2 --> U7[U7 Payroll and clock integrity]
  U2 --> U8[U8 PO opening and pay periods]
  U6 --> U16[U16 Team assignment]
  U2 --> U17[U17 Item creation]
  U2 --> U18[U18 Exchange rates]
  U2 --> U19[U19 Recoverable taxes]
  U2 --> U9[U9 Inventory and barcode]
  U2 --> U10[U10 Production and simulation]
  U17 --> U9
  U3 --> U12[U12 Real dashboards]
  U2 --> U13[U13 Mobile release config]
  U2 --> U14[U14 Hardening and sessions]
  U1 --> U15[U15 Client tests and CI]
  U4 --> TAG[v1 tag]
  U7 --> TAG
  U9 --> TAG
  U10 --> TAG
  U11 --> TAG
  U12 --> TAG
  U13 --> TAG
  U14 --> TAG
  U15 --> TAG
```

Contract production flow every API unit follows (per `packages/api-spec/README.md`): hand-written split spec → Redocly bundle (`packages/api-spec/dist/openapi.yaml`) → oapi-codegen Go strict server + openapi-typescript client types → Go handlers and web/mobile call sites, with oasdiff guarding breaking changes in CI.

Purchase-order lifecycle U8 must make reachable (today a draft can never open, while shipment recording demands an open order):

```mermaid
stateDiagram-v2
  [*] --> Draft: create PO with lines
  Draft --> Open: open PO (U8)
  Open --> Receiving: record shipment and charges
  Receiving --> Closed: complete costing
  Closed --> [*]
```

### Assumptions

- The audit-turn working-tree changes are the intended baseline and are committed as U1 without redesign.
- The executor environment can run pnpm/Go/CMake locally; Docker may be unavailable in some environments (it was unavailable in the audit session), so U15's CI Docker job is the durable proof and local Docker checks are reported as run-or-unavailable.
- GitHub-settings changes in U2/U15 are performed by a maintainer with admin rights; the repo-side evidence is the updated README checklist plus settings screenshots referenced in the PR, not code.
- No new runtime dependencies are introduced without a U2 decision (notably the U5 mailer and any U9/U10 native packaging).

### Risks and Dependencies

- Seed-once semantics: a database first created by the current empty-prod-seed binary stays empty; U3 must not promise upgrades of existing prod volumes.
- Contract PRs that remove `/todos` or tighten schemas will trip oasdiff against `main`; the label process in U2 must exist before U4 merges.
- Registry/account externals (Expo, email provider, app stores) can stall U5/U13; both units start with the decision-and-account checklist, not code.
- HR test surface is strong today (`services/api/internal/hr/app`, `services/api/internal/app` contract tests); U6–U8/U16–U19 changes must keep characterization coverage ahead of behavior changes.

---

## Implementation Units

### Unit Index

| U-ID | Title | Primary files | Depends on |
|---|---|---|---|
| U1 | Land audit hardening baseline | (audit diff, listed in unit) | — |
| U2 | Decisions, governance, deployment defaults | `README.md`, `.github/CODEOWNERS`, `compose.yaml` | U1 |
| U3 | Prod bootstrap and prod seed | `services/api/internal/oam/seed/prod/`, `services/api/internal/db/`, `services/api/internal/app/app.go` | U2 (Q1, Q2) |
| U4 | Todos fate | `packages/api-spec/src/paths/todos/`, `services/api/internal/server/`, `apps/web/features/todos/` | U2 (Q17) |
| U5 | Invite email and password reset | `packages/api-spec/src/paths/auth/`, `services/api/internal/oam/infra/log_mailer.go`, `services/api/internal/app/app.go` | U2 (Q4) |
| U6 | RBAC source of truth | `services/api/internal/hr/`, `services/api/internal/oam/domain/permissions.go`, `apps/web/lib/permissions.tsx` | U2 (Q5) |
| U7 | Payroll and clock integrity | `services/api/internal/hr/app/payroll.go`, `services/api/internal/hr/app/service.go`, `services/api/internal/hr/domain/rules.go` | U2 (Q6, Q13) |
| U8 | Draft-PO opening and pay periods | `packages/api-spec/src/paths/cost/purchase-order.yaml`, `packages/api-spec/src/paths/hr/pay-periods.yaml`, `services/api/internal/{cost,hr}/` | U2 (Q7 sub-decisions) |
| U16 | Team assignment lifecycle | `packages/api-spec/src/paths/teams/`, `services/api/internal/oam/` | U2 (Q7 sub-decision), U6 |
| U17 | Cost item creation | `packages/api-spec/src/paths/cost/items.yaml`, `services/api/internal/cost/` | U2 (Q7 sub-decision) |
| U18 | Exchange-rate creation | `packages/api-spec/src/paths/cost/exchange-rates.yaml`, `services/api/internal/cost/` | U2 (Q7 sub-decision) |
| U19 | Recoverable-tax creation | `packages/api-spec/src/paths/cost/`, `services/api/internal/cost/` | U2 (Q7 sub-decision) |
| U9 | Inventory and barcode | `packages/api-spec/src/paths/inventory/` (new), `apps/mobile/src/`, `apps/web/features/inventory/` | U2 (Q8), U17 |
| U10 | Production and simulation | `services/sim/src/cli/main.cpp`, `services/api/internal/simrunner/runner.go`, root `api-spec/` | U2 (Q9) |
| U11 | Registration and company profile | `packages/api-spec/src/paths/`, `apps/web/features/organization/` | U2 (Q2, Q10), U3, U6 |
| U12 | Real dashboards and web clock | `apps/web/features/home/`, `apps/mobile/src/app/(tabs)/`, `apps/mobile/src/features/home/` | U2 (Q16), U3 |
| U13 | Mobile release configuration | `apps/mobile/app.json`, `apps/mobile/eas.json`, `apps/mobile/app.config.ts` | U2 (Q14) |
| U14 | Hardening and session lifecycle | `services/api/internal/httpx/`, `services/api/internal/server/server.go`, `services/api/internal/oam/app/auth_service.go` | U2 (Q11, Q12, Q15) |
| U15 | Client tests and CI completion | `apps/web/package.json`, `apps/mobile/package.json`, `.github/workflows/ci.yml` | U1 |

### PR1: Baseline

Waits on: nothing. This group exists so every later group builds on verified ground.

### U1. Land audit hardening baseline

- **Goal:** Commit and verify the audit-turn fixes already in the working tree.
- **Requirements:** R1, R2, R16, R19.
- **Dependencies:** none.
- **Files:** Modify (already changed, uncommitted): `.dockerignore`, `README.md`, `apps/web/Dockerfile`, `apps/web/lib/role.tsx`, `package.json`, `packages/api-spec/dist/openapi.yaml`, `packages/api-spec/src/components/schemas/members/AcceptInviteRequest.yaml`, `packages/api-spec/src/paths/auth/sign-in.yaml`, `services/api/Dockerfile`, `services/api/cmd/api/main.go`, `services/api/internal/db/db_test.go`, `services/api/internal/db/migrate.go`, `services/api/internal/oapi/oapi.gen.go`, `services/sim/package.json`, `services/sim/tests/CMakeLists.txt`, `packages/api-client/src/schema.gen.ts`. Create: `packages/api-spec/src/components/responses/TooManyRequests.yaml`, `services/api/.dockerignore`, `services/sim/tests/kernel_test.cpp`.
- **Approach:**
  1. Review the diff as one hardening change (env fail-closed image defaults, seed env-mismatch guard, contract drift, sim test, ignore files).
  2. Confirm `pnpm gen` produces no further drift and `pnpm api:breaking` stays clean against `origin/main`.
- **Patterns to follow:** Existing diff; `services/api/internal/db/db_test.go` regression-test shape (`TestSeedRefusesOtherEnv`).
- **Test scenarios:**
  - Happy path: full `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass; sim reports 1/1 kernel test.
  - Error path: prod binary against a dev-seeded file exits at startup naming the seeded env (already covered by unit test; re-confirm live once).
- **Verification:** Commands above plus `go test ./...` in `services/api`; report exit codes and the sim test count.

### PR2: Decisions and governance

Waits on: PR1, merge order only. Separate PR because platform/API-reviewer ownership (`.github/`, `compose.yaml`) is distinct from feature areas.

### U2. Decisions, governance, deployment defaults

- **Goal:** Record every Open Question outcome and make the repo's governance/defaults match them.
- **Requirements:** R2, R3. Enables R1, R4–R14, R17, R18.
- **Dependencies:** U1.
- **Files:** Modify: `docs/plans/2026-12-11-0352-feat-orbit-v1-release-plan.md` (canonical decision record — outcomes appended to Open Questions), `README.md` (mirror of deployment/governance outcomes, setup checklist, env/deployment tables, roadmap status), `.github/CODEOWNERS`, `compose.yaml` (only if Q11 flips the default).
- **Approach:**
  1. Resolve Q1–Q17 incrementally with the team — there is no atomic all-questions gate. Record each outcome in this plan as soon as it is decided; each gated unit consumes only its named questions (per its Dependencies) and may start on those outcomes while unrelated questions (store accounts, mail provider, simulation scope) remain open. Q1+Q2 are recorded as one coherent pair (see Q2).
  2. Replace `@your-org/*` CODEOWNERS with the real identities from Q3, adding missing areas (`services/sim/`, `packages/design-tokens/`, `compose.yaml`) to their champions. Record a named approver for each PR group, or explicitly collapse groups onto the approvers who actually exist and restate the R3 required-review claims to match that bench. Create the `api-breaking-change` label and enable required `ci` + `api-breaking-changes` checks with code-owner review (settings change, reported as evidence).
  3. Record one shared descope presentation rule for every descoped area: nav entry kept or removed, route/deep-link landing behavior, page copy, and user exit. The U8/U16–U19, U9, U10, and U11 descope arms follow this rule instead of inventing per-area treatments. PR2 also lands U15's Docker-image CI jobs (api/web builds) early so PR6/U10 verification can cite CI image evidence at merge time.
  4. Apply the Q11 Compose decision; if the default flips to prod, document the explicit dev override (`ORBIT_ENV=dev`) in the same change.
- **Patterns to follow:** `.github/CODEOWNERS` header comments; `README.md` "Repository setup still to do" checklist.
- **Test expectation:** none — governance/settings change with no runtime behavior beyond the Q11 default.
- **Verification:** `pnpm docker:up` (or documented unavailable) shows the decided env/seed posture; CODEOWNERS paths resolve to existing directories; README checklist items link to the settings evidence. Report which Q outcomes were recorded vs. left open.

### PR3: Identity foundation

Waits on: the Q1/Q2 outcomes (for U3) and Q17 outcome (for U4) recorded under U2 — needed before this group can start, not the whole PR2 group. Separate PR because it carries migrations/seeds and contract changes under API-reviewer ownership.

### U3. Prod bootstrap and prod seed

- **Goal:** A fresh prod database gains its first signing-in owner under the Q2 model.
- **Requirements:** R1, R2.
- **Dependencies:** U2 (Q1, Q2).
- **Files:** Create: `services/api/internal/oam/seed/prod/<ts>_oam_bootstrap.sql`, `services/api/internal/hr/seed/prod/<ts>_hr_bootstrap.sql`, `services/api/internal/cost/seed/prod/<ts>_cost_bootstrap.sql` (names via `pnpm db:new <area> <what> --seed prod`). Modify (only on the tenancy arm of Q2): `services/api/internal/oam/infra/seed.go` (`DemoOrg` hard-coding), `services/api/internal/app/app.go` (auth wiring), `services/api/internal/oam/app/auth_service.go` (thread `member.OrgID` through session/policy/badge/device lookups), `packages/api-spec/src/paths/auth/sign-in.yaml` + `methods.yaml` and related schemas (org-resolution mechanism per Q2 outcome), `services/api/internal/oam/domain/repository.go` + member repositories (global member-by-email lookup if that mechanism is chosen). Test: `services/api/internal/app/app_test.go` or a new prod-setup integration test in `services/api/internal/db/db_test.go` style.
- **Approach:**
  1. Tenancy arm first step (before any provisioning code): author the create-organization/first-owner contract spec-first (org-scoped auth replacing `DemoOrg`) inside this unit — U11 later consumes it for self-serve UI and does not author it. Seed-replication arm: realistic org/members/teams/history with no live credential material in committed SQL.
  2. Credentials on either arm: the first-owner (and any seeded member) credential is provisioned at first boot from operator-supplied env/secret input generated per member outside git, stored only as a hash; plaintext goes only to the operator out-of-band (never the repo or logs) and the seeded credential must change at first sign-in before normal use. No live password, PIN, or token in committed SQL on any arm; demo secrets (`orbit-dev-123`, badge PIN, kiosk token) stay dev-seed-only. The rotation/revocation owner is named in the recorded Q2 outcome.
  3. Document the fresh-volume requirement: prod seed loads only into a never-seeded file; existing empty prod files need a reset, stated in `services/api/README.md`.
- **Patterns to follow:** `services/api/internal/oam/seed/dev/` SQL shape; `services/api/internal/db/migrate.go` collect/seed naming checks; `pnpm db:new` output.
- **Test scenarios:**
  - Happy path: fresh prod file seeds (or first-boot provisioning completes); owner sign-in via `POST /auth/sign-in` returns a session and `GET /members` succeeds with it.
  - Error path: prod against a dev-seeded file still refuses (AE1); sign-in with the old demo password fails in prod; the seeded credential forces a password change before normal use; no plaintext prod password appears in the repo (`rg` for the provisioned secret and demo secrets in prod seed paths returns nothing).
  - Integration: dev startup unchanged (dev seed, dev token) after the refactor arm, if taken.
- **Verification:** `go test ./...` in `services/api`; live smoke on a temp prod DB (counts for organizations/members > 0, sign-in 200, wrong-password 401); `pnpm lint` (go vet).

### U4. Todos fate

- **Goal:** No unauthenticated demo CRUD ships in the tagged contract (R15).
- **Requirements:** R15, R16.
- **Dependencies:** U2 (Q17).
- **Files:** Modify/delete per decision: `packages/api-spec/src/paths/todos/collection.yaml`, `packages/api-spec/src/paths/todos/item.yaml`, `packages/api-spec/src/components/schemas/todos/`, `packages/api-spec/src/openapi.yaml`, `services/api/internal/server/server.go`, `services/api/internal/server/store.go`, `apps/web/features/todos/`, `apps/mobile/src/components/todo-row.tsx`, `packages/api-client/src/index.ts`, `README.md`, `apps/web/README.md`. Regenerated: `packages/api-spec/dist/openapi.yaml`, `services/api/internal/oapi/oapi.gen.go`, `packages/api-client/src/schema.gen.ts`.
- **Approach:**
  1. Removal arm: add nothing; remove spec paths/schemas, handlers/store, and client feature code in one contract PR; expect oasdiff ERR vs. `main` and use the U2 label process deliberately.
  2. Protect arm: add `security` to the todo operations in spec, check `PrincipalFrom` in handlers like every non-public operation, and convert the web todos feature to client-side calls — client components call `browserApi` with `authHeaders(role)` (the session token lives in browser storage and does not exist server-side); delete `apps/web/features/todos/actions.ts` and `queries.ts` rather than pointing them at `authHeaders`.
  3. Either arm: fix stale README claims that the shipped demo feature is todos.
- **Patterns to follow:** `packages/api-spec/src/paths/members/collection.yaml` security blocks; `services/api/internal/server/oam.go` principal checks; breaking-change policy in `packages/api-spec/README.md`.
- **Test scenarios:**
  - Removal arm: `GET /todos` returns 404/405 from the generated router; Go contract tests and both typechecks pass with no todo references (`rg -n "todos|Todo" apps services packages` outside history).
  - Protect arm: unauthenticated `GET/POST/PATCH/DELETE /todos` → 401; authenticated owner request succeeds.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` output recorded (clean, or ERR with label justification), `pnpm lint typecheck test build`.

### PR4: Identity completion and RBAC truth

Waits on: PR2's Q4 (for U5) and Q5 (for U6) outcomes — needed before start on those decisions, not on PR3. Separate PR because auth/RBAC changes need security-focused review distinct from HR feature work.

### U5. Invite email and password reset

- **Goal:** Invites and resets actually reach members in prod (R4, R5).
- **Requirements:** R4, R5, R16.
- **Dependencies:** U2 (Q4).
- **Files:** Modify: `packages/api-spec/src/paths/members/collection.yaml`, `packages/api-spec/src/paths/members/invite-resend.yaml`, `packages/api-spec/src/paths/auth/` (new reset request/confirm path files, incl. declared 429), `packages/api-spec/src/components/schemas/auth/` (new reset schemas), `packages/api-spec/src/openapi.yaml`, `services/api/internal/oam/infra/log_mailer.go` (replace or wrap), `services/api/internal/oam/app/member_service.go`, `services/api/internal/oam/app/auth_service.go`, `services/api/internal/oam/domain/repository.go` (revoke-by-member session operation), `services/api/internal/oam/infra/` session store implementations, `services/api/internal/app/app.go`, `README.md` env table. Create: provider mailer under `services/api/internal/oam/infra/` (name per Q4 provider), migration if reset tokens need storage beyond existing invite/session tables, web `apps/web/app/(auth)/` reset-request and reset-confirm pages plus forgot-password entry on `apps/web/app/(auth)/sign-in/page.tsx` (mirroring `invite/[token]`), mobile reset screens plus entry on `apps/mobile/src/app/sign-in.tsx` (mirroring the existing accept-invite pattern).
- **Approach:**
  1. Spec first: declare reset operations and any new request/response schemas; regenerate.
  2. Mailer port replaces/augments `LogMailer` per env: dev may still log (without live tokens in shared logs), prod sends via the decided provider using env config; mail failure surfaces honestly instead of false success.
  3. Reset tokens follow the invite pattern: hash-only storage, TTL, single-use, generic responses; accepting an invite without a password no longer strands the member (reset path covers it). Reset requests return an identical response for known, unknown, and inactive emails whether or not mail is sent, and share the sign-in per-IP+email limiter budget with a declared 429 — no enumeration oracle, no mail flood.
  4. Completing a reset revokes all existing sessions for that member (new revoke-by-member store operation; the current store exposes only per-session revoke) — a stolen session does not survive the recovery it defeated.
  5. Ship the client screens in Files above (web pages unauthenticated under `(auth)/`, mirroring `invite/[token]`; mobile equivalents): forgot-password entry on both sign-in screens, generic-success request confirmation, confirm form, expired/replayed-token state, credential-less member guided to reset, and sign-in while approval is pending explained.
- **Patterns to follow:** `services/api/internal/oam/infra/invite_token.go` and `sqlite_invite_repo.go` (hash-only, atomic claim); `log_mailer_test.go` fake-mailer seam; `MailError` mapping in `services/api/internal/server/oam.go`.
- **Test scenarios:**
  - Happy path: invite → mailer fake captures delivery → accept with password → owner approves → password sign-in works.
  - Happy path: password reset request → token → set new password → sign-in with new password works, old fails.
  - Error paths: expired/replayed/cross-org tokens → generic failure (AE4); mailer failure → invite reports failure, no phantom pending member claim.
  - Security paths: unknown-email reset request is indistinguishable from known-email; repeated requests throttle to the declared 429; a pre-reset session token returns 401 after reset while new-password sign-in works.
  - Edge: accept-invite without password, then reset completes credential setup.
  - UI paths (web + mobile): request reset from sign-in → generic success shown → follow mailed link → set password → sign in works; expired link shows the generic failure state.
- **Verification:** `go test ./...`; mailer unit tests with the fake (unit evidence only); `pnpm gen`/`pnpm lint` for the new contract surface; report provider config vars added to the README env table. **Live-delivery gate:** before R4/R5 are reported done, invite and reset messages must reach a controlled test inbox through the configured provider, including one forced provider-failure case surfaced honestly to the caller.

### U6. RBAC source of truth

- **Goal:** The presented permission matrix and actual server enforcement agree (R6).
- **Requirements:** R6, R7 (partially — session side in U14).
- **Dependencies:** U2 (Q5).
- **Files:** Modify: `services/api/internal/oam/domain/permissions.go`, `services/api/internal/hr/domain/schedule.go`, `services/api/internal/hr/domain/rules.go`, `services/api/internal/hr/app/service.go`, `services/api/internal/hr/app/schedule.go`, `services/api/internal/hr/app/swap.go`, `services/api/internal/hr/app/timeoff.go`, `apps/web/lib/permissions.tsx`, `apps/web/components/app-shell/nav-items.ts`, `apps/web/features/hr/` (hard-coded role gates), `apps/mobile/src/lib/permissions.ts`, `apps/mobile/src/app/org/_layout.tsx`, `apps/mobile/src/components/tablet-shell.tsx`, `apps/mobile/src/app/(tabs)/more.tsx`, `packages/api-spec/src/components/schemas/permissions/` (only if rows change). Test: `services/api/internal/hr/app/*_test.go`, new matrix-permutation cases in `services/api/internal/app/app_test.go` style.
- **Approach:**
  1. Wire arm: HR consults the permission repository for `schedules.publish`, `timecards.approve`, `shift.clock` (and `company.edit` where presented) as an additive gate on top of the existing scope rules — `CanReview`'s self-approval ban and team-scope checks and `CanSchedule`'s non-self scope are narrowed to compose with the matrix, never deleted in its favor. The Q5 outcome must reconcile `DefaultMatrix` with current policy before wiring (today Owner lacks `timecards.approve` and HR Admin lacks `schedules.publish`, both of which work today under the hard-coded rules), updating domain defaults and any web/mobile defaults in this same unit.
  2. Removal arm: delete unpresented rows from defaults/spec/UI/audit summaries and document the hard-coded policy as the policy. Do not do both.
  3. Align clients: replace hard-coded role lists with `useCan(action)`/matrix queries; keep client hiding as UX only per KTD4.
- **Patterns to follow:** `services/api/internal/cost/app/service.go` matrix enforcement (`costs.view`, `goods.receive`); `apps/web/README.md` "Permissions in the UI" section.
- **Test scenarios:**
  - Happy/deny matrix: for each of the four actions × representative roles, allowed role succeeds and denied role gets 403 (AE2), including schedule publish, timecard approve, clock in/out.
  - Scope guards under the wire arm: a supervisor cannot approve their own correction or another team's correction even when the matrix allows their role; Owner timecard approval and HR Admin schedule publishing behave as the reconciled Q5 defaults specify.
  - Removal arm: deleted matrix rows are absent from spec, defaults, UI, and audit summaries, and representative allowed/denied roles still succeed/get 403 under the documented hard-coded policy for the four actions.
  - Edge: matrix row removed/renamed mid-flight behaves as the Q5 decision specifies; employees still cannot reach org routes by deep link (403 from API, not just hidden nav).
  - Integration: web/mobile gating hides the same actions the API denies (manual smoke + typecheck).
- **Verification:** `go test ./...` (HR + app suites), `pnpm lint typecheck`, `pnpm api:breaking` if permission schemas changed.

### PR5: HR integrity and reference data

Waits on: PR4 — needed before start because U6 (RBAC source of truth) is an input to the team-assignment unit (U16, team scoping). Separate PR: HR-area champion review, payroll semantics need HR-owner sign-off.

### U7. Payroll and clock integrity

- **Goal:** Pay statements reconcile with timecards under all clock/correction paths (R8, R10 partially).
- **Requirements:** R8.
- **Dependencies:** U2 (Q6, Q13).
- **Files:** Modify: `services/api/internal/hr/app/payroll.go`, `services/api/internal/hr/app/service.go`, `services/api/internal/hr/domain/rules.go`, `services/api/internal/hr/domain/payroll.go` (labelling only, if Q6 requires), `packages/api-spec/src/components/schemas/hr/PayStatement.yaml` (only if labelling changes), `apps/web/features/hr/components/payroll-view.tsx`, `apps/web/features/hr/components/pay-stub.tsx`, `apps/web/features/hr/components/my-pay-view.tsx`. Test: `services/api/internal/hr/app/payroll_test.go`, `services/api/internal/hr/app/service_test.go`, `services/api/internal/app/hr_payroll_test.go`.
- **Approach:**
  1. Implement the Q6 rules around a numeric invariant: each statement equals the counted punch set Q6 names, closed statements are immutable, and post-close clock-out/corrections are rejected or land as labelled supplemental adjustments in the next run (per Q6) — never silent edits to closed hours. Decide the fate of `NeedsReview` punches at payroll time (block, exclude with report, or pay — per decision), and close the lock bypasses on that basis.
  2. Surface the decided arm in the HR screens above: blocked-run flagged-punch list with route to review, excluded-punch report in the run view, and any simulated labelling on stubs/my-pay — so an HR admin can tell why pay differs from timecards without reading API responses.
  3. Keep re-run semantics explicit: if a run can never re-run, late changes must be impossible, not silent.
  4. Characterization first: existing HR tests pin current behavior before the change where behavior is intentionally altered.
- **Patterns to follow:** `services/api/internal/hr/app/service.go` period-lock check at clock-in; payroll "approved hours" contract in `services/api/internal/hr/app/payroll.go` docs.
- **Test scenarios:**
  - Happy path: reviewed punches in a closed period produce statements matching the timecard totals (statement total equals the Q6-named counted set, in hours and cents).
  - Error paths: payroll with unresolved flagged punches follows AE3; clock-out or correction approval into a closed/paid period is rejected or becomes a labelled next-run adjustment (per Q6), never edits the closed statement; the payroll screens show the blocked/excluded list and labelling the decision requires.
  - Edge: unscheduled clock-in still flags `NeedsReview` and appears in the supervisor review flow.
- **Verification:** `go test ./...`; scenario list above in HR tests; call out any spec text updated to match implemented semantics.

### U8. Draft-PO opening and pay periods

- **Goal:** The two reference-data dead ends on the daily flow gain operations (or a recorded descope): a draft PO can be opened so shipment recording proceeds, and a pay period can be created so timecard/payroll defaults resolve (R9).
- **Requirements:** R9, R10 (swap visibility if Q13 includes it — see Approach step 3).
- **Dependencies:** U2 (Q7 sub-decisions for PO-open and pay-period; Q13 for the optional HR behaviors).
- **Files:** Modify: `packages/api-spec/src/paths/cost/purchase-order.yaml` (open transition), `packages/api-spec/src/paths/hr/pay-periods.yaml` (create/close), related schemas under `packages/api-spec/src/components/schemas/{cost,hr}/`, `packages/api-spec/src/openapi.yaml`, `services/api/internal/cost/app/service.go`, `services/api/internal/cost/domain/shipment_new.go` (error text), `services/api/internal/hr/app/` (period creation/closure), minimal web forms in `apps/web/features/{analytics,hr}/`. Create: new path files per operation, following one-file-per-path layout.
- **Approach:**
  1. Spec-first both operations; skip either Q7 descopes and record the descope (with the U2 presentation rule) in `README.md`/release notes instead.
  2. Domain rules first (PO opening requires lines; period creation guards overlaps per existing rules), then handlers, then minimal client forms.
  3. Overnight shifts and swap-recipient visibility only as Q13 decides — availability `Fits`/listing scope changes with tests if in. This step is separable from the PO/period operations and may land or descope independently.
- **Patterns to follow:** Existing cost create flows (`packages/api-spec/src/paths/cost/suppliers.yaml`, `purchase-orders.yaml`); HR period defaults in `services/api/internal/hr/app/service.go`.
- **Test scenarios:**
  - Happy paths: draft PO opens → shipment recording succeeds (F4); create period → timecard default resolves instead of 404.
  - Error paths: shipment against a still-draft PO fails with the actionable message; overlapping period creation → problem+json 422.
  - Edge (only if Q13 in scope): overnight shift accepted/rejected per decision; swap recipient sees (or per decision, does not see) incoming request.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` clean (additive), `go test ./...`, `pnpm lint typecheck`; new-operation contract tests in `services/api/internal/app/`.

### U16. Team assignment lifecycle

- **Goal:** Teams can be created and assigned (invite gains a team) so supervisor scope, correction routing, and swap candidacy work for API-created members (R9).
- **Requirements:** R9.
- **Dependencies:** U2 (Q7 sub-decision), U6 (team scoping consumes the assignment).
- **Files:** Modify: `packages/api-spec/src/paths/teams/collection.yaml`, `packages/api-spec/src/components/schemas/{teams,members}/` (invite team field), `packages/api-spec/src/openapi.yaml`, `services/api/internal/oam/app/member_service.go`, `services/api/internal/oam/domain/member.go`, minimal web/mobile team assignment UI.
- **Approach:** Spec-first create-team and invite-with-team; domain default when team omitted per Q7 sub-decision; handlers then forms.
- **Test scenarios:**
  - Happy path: create team → invite with team → supervisor scope resolves to that team.
  - Error path: invite/supervisor assignment outside caller's scope → 403; unknown team → 422.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` clean, `go test ./...`, `pnpm lint typecheck`.

### U17. Cost item creation

- **Goal:** Cost items can be created through the API (PO creation currently requires pre-existing seeded items) (R9).
- **Requirements:** R9.
- **Dependencies:** U2 (Q7 sub-decision).
- **Files:** Modify: `packages/api-spec/src/paths/cost/items.yaml`, `packages/api-spec/src/components/schemas/cost/`, `packages/api-spec/src/openapi.yaml`, `services/api/internal/cost/app/service.go`, `services/api/internal/cost/domain/rules.go`, minimal web item form in `apps/web/features/analytics/`.
- **Approach:** Spec-first create-item; duplicate-code rule from existing domain validation; handler then form.
- **Test scenarios:**
  - Happy path: create item → PO line with that item succeeds.
  - Error path: duplicate item code → problem+json 422.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` clean, `go test ./...`, `pnpm lint typecheck`.

### U18. Exchange-rate creation

- **Goal:** Exchange rates can be created through the API (USD purchase orders currently require a seeded rate) (R9).
- **Requirements:** R9.
- **Dependencies:** U2 (Q7 sub-decision).
- **Files:** Modify: `packages/api-spec/src/paths/cost/exchange-rates.yaml`, `packages/api-spec/src/components/schemas/cost/`, `packages/api-spec/src/openapi.yaml`, `services/api/internal/cost/app/service.go`, minimal web form.
- **Approach:** Spec-first create-rate; effective-date/duplicate rules from existing domain code; handler then form.
- **Test scenarios:**
  - Happy path: create rate → USD PO/shipment costing uses it.
  - Error path: costing without a required rate → actionable 422 naming the missing rate.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` clean, `go test ./...`, `pnpm lint typecheck`.

### U19. Recoverable-tax creation

- **Goal:** Recoverable taxes can be created through the API instead of arriving only via seed (R9).
- **Requirements:** R9.
- **Dependencies:** U2 (Q7 sub-decision).
- **Files:** Create/modify: new path file under `packages/api-spec/src/paths/cost/` for tax creation, `packages/api-spec/src/components/schemas/cost/`, `packages/api-spec/src/openapi.yaml`, cost app/infra tax handling, minimal web form. New migration only via `pnpm db:new cost <what>` if storage is missing.
- **Approach:** Spec-first create-tax following the shipment-charge patterns already in spec; domain validation first, then handler and form.
- **Test scenarios:**
  - Happy path: create tax → shipment charge using it lands in landed-cost breakdown.
  - Error path: invalid tax definition → 422 problem response.
- **Verification:** `pnpm gen` drift-free, `pnpm api:breaking` clean, `go test ./...`, `pnpm lint typecheck`.

### PR6: Missing functional areas (conditional)

Waits on: PR5 for U9 (item model input from U17) and the Q9 outcome for U10 — needed before start on those inputs. Separate PR because these areas carry new native surface (camera, C++ packaging) under the William-owned champion area.

### U9. Inventory and barcode tracking

- **Goal:** Worker scans a barcode and sees the matched item/stock; web stock view reflects scans (R11), if Q8 keeps it in v1.
- **Requirements:** R11.
- **Dependencies:** U2 (Q8), U17 (item model decision).
- **Files:** Create: `services/api/internal/inventory/` area (`schema.go`, `migrations/`, `seed/dev/` via `pnpm db:new inventory <what>`), `packages/api-spec/src/paths/inventory/`, `packages/api-spec/src/components/schemas/inventory/`, `apps/mobile/src/features/inventory/` (scanner screens), `apps/web/features/inventory/` (replace `.gitkeep` placeholder). Modify: `packages/api-spec/src/openapi.yaml`, `services/api/internal/app/areas.go`, handlers in `services/api/internal/server/`, `apps/web/app/(dashboard)/inventory/page.tsx`, `apps/mobile/src/app/receive/[shipmentId].tsx` (remove "arrives with Inventory" stub copy), `.github/CODEOWNERS` inventory paths.
- **Approach:**
  1. Spec-first the minimal v1 slice Q8 defines: identify item by barcode/code, read stock, record scan in/out. Reuse cost items if Q8 says so; otherwise new `inventory_*` tables.
  2. API area + handlers + contract tests before clients.
  3. Mobile: extend the existing badge-QR camera pattern to item labels via `expo-camera` (already a plugin); web: replace placeholder page with stock list/detail wired to the typed client.
  4. Receiving hook (required for F5): on `RecordReceipt`, cost receiving writes inventory movements for each receipt line's usable quantity — resolved receipt line → shipment line → order line → item — through the inventory repository in the same transaction (`services/api/internal/db` tx helpers), so recorded receipts move stock without a separate scan. Files: `services/api/internal/cost/app/receiving.go` (or current receiving service) calls the inventory writer; no new endpoint.
- **Patterns to follow:** Cost receiving flow end to end (spec → domain → infra → mobile receiving); kiosk camera handling in `apps/mobile/src/features/kiosk/idle-view.tsx` for scanner UX only.
- **Test scenarios:**
  - Happy path: scan seeded item code → item details returned; record movement → stock decrements/increments and web list reflects it.
  - Error paths: unknown barcode → clean not-found problem; movement without auth/permission → 401/403.
  - Integration: receiving a shipment updates the same stock the web inventory page shows (F5).
- **Verification:** `go test ./...`, `pnpm lint typecheck build` (mobile export includes scanner screen), manual/emulator scan evidence reported if hardware unavailable. If Q8 descopes: this unit is replaced by removing placeholder copy and labelling the area not-in-v1 — report that outcome instead.

### U10. Production and simulation

- **Goal:** Either a working design→publish→run flow (R12) or an explicit descope with no dead half-surface.
- **Requirements:** R12.
- **Dependencies:** U2 (Q9).
- **Files:** Conditional. Build arm — create/modify: `packages/api-spec/src/paths/factory/` and `packages/api-spec/src/paths/run/` (folded from root `api-spec/paths/`), `packages/api-spec/src/components/schemas/factory|run/`, `services/sim/src/cli/main.cpp` (real kernel CLI: `--model/--seed/--out`, `trace.bin` + `summary.json`, exit codes 2/3), `services/api/internal/simrunner/runner.go` (sanitize `runID`, require configured timeout/binary), `services/api/internal/app/app.go` (wire runner), `services/api/internal/server/` (factory/run handlers), `services/api/Dockerfile` (C++ build stage + binary), `apps/web/features/production/` and `apps/web/app/(dashboard)/production/page.tsx`. Delete after folding: root `api-spec/`, root `api.gen.go`, root `package-lock.json`. Descope arm — modify: `apps/web/app/(dashboard)/production/page.tsx` (honest not-in-v1 state), audit-action labels if misleading, `README.md` claims; root stray files still deleted or moved under `packages/api-spec/` with a note.
- **Approach:**
  1. Build arm, definitions first (before CLI/handlers): file the missing semantics as their own reviewed step — FactoryDef-to-kernel-block mapping (nodes/edges/ports/recipes/holding → block scheduling, durations, queues), JSON ingestion for the model file (dependency/vendoring choice for CMake and the Docker build), `trace.bin` format and `summary.json` schema, and draft/config/run persistence with async execution status (queued/running/done/failed). Only then CLI, handlers, and packaging against that definition; if the definitions cannot be made estimable in this unit, stop and re-plan rather than inventing semantics mid-wiring. Spec-first from the root factory contract, reconciled to canonical Redocly strictness; register an area in `services/api/internal/app/areas.go` (as U9 does for inventory) only if runs persist server-side.
  2. CLI implements the runner's existing contract exactly (outputs and exit-code mapping in `runner.go`); kernel tests from U1 stay the regression base, plus one CLI contract test.
  3. Package the binary in the API image (multi-stage CMake build) or explicitly document local-binary deployment; never ship a handler whose binary is absent.
- **Patterns to follow:** `services/sim/src/kernel/` (block/context/run_result), `services/sim/tests/kernel_test.cpp`; spec layout in `packages/api-spec/src/paths/cost/`.
- **Test scenarios:**
  - Happy path: publish a small factory → run with seed → summary/trace returned and displayed (F6).
  - Error paths: invalid model → `model_error`; tick storm → `tick_storm`; timeout → `timeout`; path-traversal `runID` rejected.
  - Descope arm: production page states not-in-v1; `rg` shows no factory/run routes in the shipped spec; sim kernel tests still pass.
- **Verification:** `pnpm --filter sim build && pnpm --filter sim test` (≥1 real test, no-tests=error), `go test ./...`, `pnpm gen` stability, `pnpm build`. Docker image contains the binary (build-arm evidence: `docker run` listing or CI job from U15).

### PR7: Onboarding and home truthfulness

Waits on: PR3 and PR4 — needed before start for U11 (bootstrap/org semantics and `company.edit` enforcement are inputs). Separate PR because it is primarily web-surface work under the organization champion.

### U11. Company registration and profile persistence

- **Goal:** Registration creates a real company (or is removed from the release surface) and company settings persist (R13).
- **Requirements:** R13, R2 (demo posture).
- **Dependencies:** U2 (Q2, Q10), U3, U6.
- **Files:** Modify: `packages/api-spec/src/paths/` (organization create/profile operations per Q10), `packages/api-spec/src/components/schemas/members|auth/` as needed, `services/api/internal/oam/app/` (`member_service.go`/`auth_service.go` org provisioning), `services/api/internal/server/` handlers, `apps/web/features/organization/components/register-view.tsx`, `apps/web/features/organization/components/company-view.tsx`, `apps/web/features/organization/company-data.ts`, `apps/web/features/organization/index.ts` (wire or delete dead `CompanyView`), `apps/web/app/(auth)/register/page.tsx`. Migrations only via `pnpm db:new oam <what>` if columns are missing.
- **Approach:**
  1. Consume the create-organization/first-owner contract authored in U3 (tenancy arm) — this unit does not author it. Spec-first only the profile slice: get/update company profile under the `company.edit` rule from U6.
  2. Replace prototype local state and banners with typed-client calls; rejected submissions surface problem details inline.
  3. Descope arm: remove `/register` route and dead `CompanyView` from the release build and say so in release notes.
- **Patterns to follow:** Invite/accept flow (`accept-invite-view.tsx`) for token-less registration UX; roles-matrix mutation shape for profile updates.
- **Test scenarios:**
  - Happy path: register → org + owner exist → owner signs in → profile edit persists across reload.
  - Error paths: duplicate registration/email per spec validation; non-owner profile edit → 403 from API.
  - Edge: registration when any Q2 bootstrap already exists behaves as decided (no second implicit org).
- **Verification:** Build arm: `go test ./...` (new org-creation integration test), `pnpm lint typecheck build`, manual web smoke recorded (register → sign-in → edit → reload). Descope arm instead: `/register` route and dead `CompanyView`/register UI are absent from the release build (route inventory + `rg` evidence) and `pnpm lint typecheck build` pass.

### U12. Real dashboards and web clock

- **Goal:** Home screens stop presenting fabricated operational data (R14).
- **Requirements:** R14.
- **Dependencies:** U2 (Q16), U3 (seeded data to show).
- **Files:** Modify/delete: `apps/web/features/home/mock-data.ts` (delete), `apps/web/features/home/components/home-view.tsx`, `apps/mobile/src/features/home/mock-data.ts` (delete or repurpose), `apps/mobile/src/app/(tabs)/index.tsx`, `apps/mobile/src/app/(tabs)/tasks.tsx`, `apps/web/components/app-shell/sidebar.tsx` (only if nav labels change). Create (only if Q16 chooses it): aggregate read operations under `packages/api-spec/src/paths/` (e.g., dashboard summary) with schemas, plus handlers in `services/api/internal/server/`.
- **Approach:**
  1. Implement the Q16 shape: prefer client-side composition of existing endpoints unless aggregates are clearly needed; any new endpoint is spec-first.
  2. Web home clock button calls the real `/hr/clock` endpoints with the session token; mobile Tasks renders API data or an honest empty state.
  3. Empty/error states are first-class: no stats render until data loads (`useCan`-style false-while-loading discipline).
- **Patterns to follow:** Mobile home real queries in `(tabs)/index.tsx`; cost-data provider loading/error handling in `apps/web/features/analytics/cost-data.tsx`.
- **Test scenarios:**
  - Happy path: seeded dev data → owner/supervisor/employee homes show matching counts; web clock-in creates a real time entry visible on mobile.
  - Error path: API 403/500 → inline error/empty state, no fabricated numbers.
  - Edge: member with no shifts/tasks sees empty states, not mock tasks.
- **Verification:** `pnpm lint typecheck build`, `go test ./...` if endpoints added, recorded manual smoke per role on web + mobile web export.

### PR8: Release configuration and proof

Waits on: the Q14 outcome for U13 (U15 depends only on U1 and may land independently). Separate PR because U13/U15 touch release tooling owned by platform reviewers, not feature areas.

### U13. Mobile release configuration

- **Goal:** Production EAS builds point at the real API under owned identities (R17).
- **Requirements:** R17.
- **Dependencies:** U2 (Q14).
- **Files:** Modify: `apps/mobile/app.json` (`ios.bundleIdentifier`, `android.package`, updates/runtimeVersion per Q14), `apps/mobile/eas.json` (preview/production `EXPO_PUBLIC_API_URL`, submit config), `apps/mobile/app.config.ts` (only if variant IDs are derived there). No source changes expected; `apps/mobile/src/lib/api.ts` resolution stays as-is.
- **Approach:**
  1. Apply the Q14 identities/hosts; remove every `example.com` URL. Keep `IOS_BUNDLE_ID` dev override working.
  2. Configure OTA (`updates` + `runtimeVersion` policy) only as decided; otherwise record manual-release process in `README.md`.
  3. Set submit credentials ownership in the PR evidence (values live in EAS/store consoles, never in the repo).
- **Patterns to follow:** Current `eas.json` profile structure; Expo docs on unique identifiers (audit Context7/Exa findings).
- **Test expectation:** none in-repo beyond doctor/export below — real proof is an EAS preview build, reported as evidence.
- **Verification:** `pnpm --filter mobile doctor`, `pnpm --filter mobile build`, `rg -n "example\.com|com\.example" apps/mobile/app.json apps/mobile/eas.json` returns nothing; EAS preview build ID + installed-app API target recorded (or explicitly unavailable with reason).

### U14. Hardening and session lifecycle

- **Goal:** Exposure and session behavior match the recorded policy (R18, R7, R2).
- **Requirements:** R2 (verify Q11 posture), R7, R18.
- **Dependencies:** U2 (Q11, Q12, Q15).
- **Files:** Modify: `services/api/internal/httpx/docs.go`, `services/api/internal/httpx/cors.go`, `services/api/internal/httpx/validate.go` (max-bytes guard ahead of validation), `services/api/internal/server/server.go` (`GetHealth`), `services/api/internal/app/app.go` (docs/spec gating, middleware order, body limit), `services/api/cmd/api/main.go` (timeouts), `services/api/internal/oam/app/auth_service.go` (session revocation on policy/badge/device/role change, TTL ceiling), `services/api/internal/oam/domain/auth.go` (TTL bounds), `apps/web/lib/role.tsx` (global 401 handling; token storage only if Q15 changes it), `apps/mobile/src/lib/role.tsx` (global 401 handling), `README.md` (deployment topology: TLS terminator, single-replica SQLite, proxy env vars, body-limit cap). Create: `services/api/internal/httpx/*_test.go` additions for headers/limits, contract/auth-matrix test in `services/api/internal/app/` (enumerates generated operations).
- **Approach:**
  1. Implement the Q12 policy: gate `/docs`+`/openapi.json` per env/decision, make `/health` verify DB reachability (server needs an injected pinger), add security headers the policy names. Body bounding is unconditional (not part of Q12 discretion): install a max-bytes limit in httpx ahead of the request validator — cap documented in `README.md` and sized above the largest legitimate payload, including any U10 simulation model — returning a 413 problem response when exceeded, since unauthenticated endpoints (sign-in, invite, reset) otherwise force unbounded buffering on the single-replica host.
  2. Session lifecycle: revoking a badge/device, tightening auth policy, or changing a member's role deactivates affected sessions; TTL gains a maximum from the domain policy. Clients get one global handler for 401 on an authenticated call (web module + mobile store above): clear the local session and redirect to sign-in with a session-ended notice, reusing the existing sign-out primitive — no per-screen dead-token errors.
  3. Verify the Q11 Compose env/seed posture implemented by U2 during this unit's both-env smoke (R2 evidence lives here, Q11 decision lives in U2).
  4. Q15 arm: localStorage remains (documented residual risk) or cookie migration lands as its own spec/client change — not both.
- **Patterns to follow:** Existing fail-closed proxy-IP handling in `services/api/internal/server/auth.go`; httpx middleware tests in `cors_test.go`.
- **Test scenarios:**
  - Happy path: health returns 200 only with a reachable DB; docs served/blocked per policy in each env.
  - Error paths: oversized body to an unauthenticated endpoint (sign-in) → 413 problem response; revoked session token → 401 on next call after badge/policy/device/role change, and the client lands on sign-in with the session-ended notice (not per-screen errors); TTL expiry takes the same client path.
  - Auth matrix: enumerated generated operations all reject unauthenticated prod requests except sign-in, invite acceptance, password reset, methods lookup, and health (the Success Criteria evidence this unit owns).
  - Edge: trusted-proxy env unset → forwarded headers still ignored (existing behavior pinned).
- **Verification:** `go test ./...` (httpx + server + oam suites), live smoke in both envs for docs/health, `pnpm lint`.

### U15. Client tests and CI completion

- **Goal:** CI proves the release claims it makes (R19, R3 evidence).
- **Requirements:** R19, R3.
- **Dependencies:** U1. (Client smoke tests land with the features they cover; minimum viable set here is sign-in + one dashboard + one mutation per app.)
- **Files:** Modify: `apps/web/package.json` (add `test`), `apps/mobile/package.json` (add `test`), `.github/workflows/ci.yml` (Docker image builds for api/web, pinned CMake/compiler setup for sim, oasdiff pinned to the local `v1.33.0` instead of floating `@v0`), `packages/design-tokens/package.json` (only if test wiring changes). Create: `apps/web/**/*.test.tsx` (sign-in smoke, home empty/error state), `apps/mobile/src/**/*.test.tsx` (sign-in smoke), shared Jest/RNTL config matching Expo/Next conventions in each app. Update: `README.md` testing table (remove "Planned" where landed).
- **Approach:**
  1. Add the smallest honest test tasks: web Jest + React Testing Library, mobile Jest via Expo setup; wire both into Turbo `test` so `pnpm test` executes them (verify they actually run, not silently skip).
  2. CI: add `docker build` jobs for `services/api` and `apps/web` images (the U1/U14 defaults make them runnable), pin the C++ toolchain instead of relying on runner preinstalls, and pin oasdiff to match `packages/api-spec/package.json`. Sequencing exception: the Docker-image jobs land early, inside PR2 alongside U2, so PR6/U10 can cite CI image evidence at merge in Docker-less environments; the test-task additions above remain in PR8.
  3. Fix the README claim "test and build for every app" to match the new reality.
- **Patterns to follow:** `packages/design-tokens` test script shape; existing `ci.yml` generation-drift guard (keep); `apps/mobile` doctor script.
- **Test scenarios:**
  - Happy path: `pnpm test` output lists executed web/mobile tests (non-zero count) and sim 1/1.
  - Negative control: temporarily breaking one assertion fails CI locally (red/green evidence recorded, then reverted).
  - CI-only: Docker builds succeed in the workflow run linked in the PR.
- **Verification:** `pnpm test` with test counts quoted, `pnpm --filter mobile doctor`, workflow run URL/ID in PR evidence, `git diff` showing no generated-artifact drift after `pnpm gen`.

> Note on unit count: this is a program plan. Execute it phase by phase; each PR group above is independently reviewable and leaves the branch shippable. If the team descopes U9/U10 in U2, PR6 collapses to the descope removals and the tag no longer waits on new-area builds.

---

## Verification Contract

| Check | Command (from repo root unless noted) | Proves |
|---|---|---|
| Contract generation is stable | `pnpm gen` twice; second run produces no diff in `packages/api-spec/dist/openapi.yaml`, `services/api/internal/oapi/oapi.gen.go`, `packages/api-client/src/schema.gen.ts` | Spec-first sync (R16) |
| Breaking-change guard | `pnpm api:breaking` (after `git fetch origin main`) | Contract compatibility vs. `main` |
| Lint | `pnpm lint` | Redocly spec rules, `go vet`, ESLint web, `expo lint`, token opacity checks via tests where applicable |
| Typecheck | `pnpm typecheck` | Web (incl. `next typegen`), mobile, api-client, design-tokens |
| Tests | `pnpm test` | Go unit/contract suites, sim kernel test (must report ≥1 test), design-token contrast, web/mobile tests after U15 |
| Go suite directly | `go test ./...` in `services/api` | API behavior without Turbo cache |
| Build | `pnpm build` | Go binary, Next production build, Expo ios/android/web exports, C++ sim |
| Mobile doctor | `pnpm --filter mobile doctor` | Expo SDK/config coherence (U13) |
| Docker (where available) | `pnpm docker:up` / `docker build` per Dockerfile | Image defaults and Compose posture (U2, U10, U15); if Docker is unavailable in the executor environment, state so and rely on the U15 CI job |
| Fresh-prod smoke | Start API with `ORBIT_ENV=prod` on a temp `DB_PATH`; sign in as seeded/provisioned owner; call `/members`; wrong-password and dev-token probes | R1 end to end; report statuses observed, not assumed |

Evidence to report per PR group: the exact commands above with exit codes and salient output lines (test counts, drift status, breaking-change verdict), plus any manual-smoke observations (role homes, EAS preview, Docker run) labelled as manual.

## Definition of Done

- Every unit in the merged groups passes its Verification field and the Verification Contract rows that apply to it.
- Contract-affecting units show a drift-free `pnpm gen` and a recorded `pnpm api:breaking` result (clean, or ERR with the label process invoked deliberately).
- No merged migration was edited; all schema changes arrive as new `pnpm db:new` files in the owning area.
- Dead code from removed prototypes/mocks/stubs (U4, U11, U12 arms) is deleted, not left behind; abandoned-attempt code does not remain in any diff.
- README deployment/env/testing sections match implemented behavior; decision outcomes from U2 are reflected wherever the code now embodies them.
- v1 tag criteria (instantiating the recorded Q1 outcome): fresh-prod smoke passes and placeholders are gone or labelled not-in-v1 under every target; PR8 external evidence (CI run, mobile config, store/TLS/mail accounts as applicable) is required in full for a real-customer target and is explicitly descoped or labelled for a demo target. Descope/fallback arms count toward the tag only where Q1 permits them.

## Deferred / Open Questions

Open Questions Q1–Q17 above are the gating list; each unit names the questions it waits on. Items deferred beyond v1 (offline, QuickBooks, Kubernetes, and the adjacent cleanups listed under Scope Boundaries) are follow-up work, not silent omissions: they re-enter planning when their roadmap iteration does.

### From 2026-12-11 review

- **Supplemental-run model vs. closed-period rejection** — U7 Payroll and clock integrity (P1, adversarial-document-reviewer, confidence 75)

  The review proposed mandating post-close changes as labelled supplemental adjustments in the next run. The plan now states the invariant either way (statement equals the Q6-named counted set; closed statements immutable) and records reject-vs-adjust as part of the Q6 decision instead of mandating one mechanism — the choice remains the team's. Disposition 2026-12-11: mandate skipped at review (stability/auth/security/architecture take priority over feature mechanisms); the choice stays inside Q6.
  Change: Q6 decides reject vs. supplemental adjustments; U7 implements the recorded arm.
