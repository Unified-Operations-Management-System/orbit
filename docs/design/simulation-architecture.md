# Future Simulation — Architecture Definition (U10 definitions-first)

**Status:** Definitions draft for team review. Architecture only — no code
changes, no feature implementation. **Scope gate:** the build arm is conditional
on the recorded Q9 decision in
`docs/plans/2026-12-11-0352-feat-orbit-v1-release-plan.md` (build
design→publish→run, or descope to kernel-only). This defines the architecture
*if* built; the descope arm still owes resolution of the orphaned root
`api-spec/` (fold in, or delete/move with a note — plan U10). Nothing here
selects Q9.

**Decision record (2026-12-11):** The requester directed the build arm via
factory_core instead of the FactoryDef adapter path defined below: the
factory_core engine (C++) and simulation-view frontend are vendored into
Orbit (`services/sim`, `packages/sim-view`, `packages/simulation-ui` @
factory_core `f8c85c1`), exposed through `POST /simulation/{verify,runs,
runs/estimate}` for authenticated owners, and mounted as the owner-only
Simulation tab playground. OD-1…19 below remain open and unresolved for the
FactoryDef path; this record does not decide them. The root `api-spec/`
fold-in debt (plan U10) likewise remains open.

**Conventions:** `DECISION` = recommended definition to adopt unless a reviewer
records otherwise. `OPEN DECISION OD-n` = fork deferred to the team; options and
blockers are listed, no choice is made. Repo-relative paths throughout.

**Sources read:** `api-spec/openapi.yaml`,
`api-spec/schemas/factory/{factory-definition,node,edge,duration,item-type,stable-id}.yaml`,
`api-spec/schemas/run/{publish,run,validation-error}.yaml`,
`api-spec/paths/{factory-draft,factory-publish,config,run,run-trace}.yaml`;
`services/sim/src/kernel/{block,context,event,event_queue,priority,kernel,run_result}.hpp`,
`services/sim/src/kernel/kernel.cpp`; `services/sim/src/cli/main.cpp` (+CMake),
`services/sim/tests/kernel_test.cpp`;
`services/api/internal/simrunner/runner.go`; `services/api/Dockerfile`; plan U10
+ Q9.

## 0. Current state (verified)

| Piece | State today |
| --- | --- |
| Kernel (`services/sim/src/kernel/`) | Real, C++23, tested: `services/sim/tests/kernel_test.cpp` covers empty model (`queue_empty`) and a self-rescheduling block (3 events, `requested`, `final_time=15`). `pnpm --filter sim test` (`ctest --no-tests=error`). |
| CLI (`services/sim/src/cli/main.cpp`) | Stub: prints `Hello, world`, exits 0. CMake output name is `sim`. |
| Go runner (`services/api/internal/simrunner/runner.go`) | Complete invocation contract, **unwired** — no caller in `services/api`. |
| Contract (`api-spec/` at root) | Orphaned root OpenAPI 3.0.3 spec (5 paths), not folded into canonical `packages/api-spec/`; U10 folds it spec-first on the build arm. |
| Web (`apps/web/app/(dashboard)/production/page.tsx`) | `EmptyState` placeholder only. API factory/run handlers + persistence do not exist. |

Kernel semantics reused as-is (`kernel.{hpp,cpp}`, `event.hpp`, `priority.hpp`,
`context.hpp`, `block.hpp`, `run_result.hpp`): a `block` has
`init/handle/finish` and predeclared `channel_count()` (<255; `no_channel=255`);
blocks get sequential `block_id`s from `add_block` order (not model
`StableId`s); the kernel is single-shot (`add_block` after `run()`, or a second
`run()`, throws). `context` offers
`schedule/schedule_self(target,delay,kind,payload,{prio,chan})`, `cancel(chan)`,
`request_stop(reason)`, `now()`; `payload` is exactly two `uint64`s (`a`,`b`).
Event order is total — `(time, priority, seq)` ascending — with priorities
`system=0, handshake=1, fault=2, completion=3, arrival=4, normal=5`. `schedule`
rejects negative delay, invalid target/channel, and `sim_time` overflow with
`model_error`. `cancel` bumps the generation of the **calling block's own**
channel; stale events are discarded lazily at pop (`stale_discarded`); a sender
cannot cancel an event destined for another block; `no_channel` events are never
stale. `request_stop` is first-wins. Run loop: guarded `init` all → pop until
stop requested / queue empty / per-tick cap (`tick_event_cap`, default
1,000,000) → guarded `finish` all. Any exception becomes `model_error`; the cap
yields `tick_storm` + recent-events ring (default 32). `stop_reason::end_time`
exists but is **never produced** by `kernel.cpp`; normal ends are
`queue_empty`/`requested`. Output is only
`run_result{reason,detail,stats{events_dispatched,stale_discarded,final_time},recent_events[]}`
— the kernel does no I/O and has no dispatch observer.

## 1. FactoryDef → kernel-block mapping

Model: `FactoryDef{schema_version≥1, name, tick_us≥1 int64 µs/tick, nodes[],
edges[], item_types[]}`. `StableId` = lowercase UUIDv7.
`LayoutDef{x,y,rotation∈{0,90,180,270}}` is editor-only, no sim semantics.
`NodeDef{id,name,ports[],holding,process?,layout}`;
`PortDef{id,name,dir∈{in,out},accepts[]? (empty=anything)}`;
`HoldingDef{capacity? (absent=unbounded, ≥1 if present), order fifo|lifo}`;
`ProcessDef{duration, concurrency≥1 default 1, recipe?}`;
`RecipeDef{consumes[],produces[]}` of `ItemQty{item_type,quantity≥1}` — schema
prose says not both empty but YAML cannot enforce it, so the validator must.
`EdgeDef{id,from,to` (`PortRef{node,port}`)`,transit:Duration}`. `Duration` =
`Fixed{ticks}`/`Uniform{lo,hi}` (int64 ≥0, discriminator `kind`).
`ItemTypeDef{id,name,tracking?}` with opt-in
`tracking.expiry.shelf_life:Duration`.

### 1.1 Blocks, ports, edges, holding

- **DECISION D1 — one kernel block per `NodeDef`; no block per edge.** Adapter
  maps `StableId→block_id`, `(node,port)→port` in side tables. An edge is a pure
  delay (no capacity/queue/recipe in schema), so transit = directly scheduled
  arrival block→block with `delay=transit`; edge identity resolved via §1.3 side
  table; per-edge counters in adapter. Alternative (edge delay-line blocks)
  rejected for v1; revisit only if edges gain capacity (**OD-2**).
- **Ports:** node block holds its port table. Edge valid only if `from.dir=out`,
  `to.dir=in` (anticipated by `port_direction_mismatch` in
  `validation-error.yaml`). Runtime behaviour on `accepts` mismatch
  (drop/queue/error): **OD-3**.
- **Holding:** node-local queue; `order` governs selection of next item(s).
  Full-holding behaviour (backpressure vs. admit-anyway): **OD-4**. Adapter
  state, not a kernel queue.

### 1.2 Process, recipes, durations, expiry

- No `process` = pass-through (arrivals become eligible for out-edges subject to
  holding). With `process`: at most `concurrency` simultaneous runs; start
  schedules a **completion event to itself** after the sampled duration, on a
  per-slot channel (§1.4), `priority::completion`; arrivals use
  `priority::arrival`, so at equal time completions fire first.
- **DECISION D2 — recipe consumes at process start, produces at completion.**
  Alternative (consume at completion) changes counts when inputs run out
  mid-process: **OD-5**, which also covers “no recipe = identity transform?”.
  Whether `quantity>1` is one batch or N singles: **OD-6** (plumbing in §1.3
  supports either).
- **Durations:** kernel time is **ticks**; `tick_us` only converts ticks→µs for
  display/`summary.json`, never scales a delay. Fixed→`delay=ticks`; Uniform→`lo
  + rng()%(hi−lo+1)` inclusive, drawn at schedule time (draw order =
  deterministic event order); validate `lo≤hi`; kernel overflow guard backstops
  absurd values as `model_error`. Zero durations legal, ordered by
  `(priority,seq)`. RNG algorithm (adapter-owned, seeded from `--seed`, name
  pinned in summary): **OD-7**. Cleanup: `duration.yaml` still calls tick length
  “TBD” — `tick_us` resolved it; fix comment in Phase 3 (§8).
- **Expiry:** adapter stamps each produced instance with `born_time` (+ sampled
  shelf life if tracked); DECISION: lazy check on consume/transfer, expired
  items dropped+counted. Fault-event or `model_error` alternatives: **OD-8**.

### 1.3 Payloads and identity

`payload{a,b}` cannot carry UUIDs. **DECISION D3:** `payload.a` = item-instance
serial (run-monotonic uint64), `payload.b` = edge serial or quantity per adapter
kind table; all other identity via side tables. Event kinds (arrival,
completion, end-condition…) are adapter-local `uint16` constants — the kernel
ignores `kind`.

### 1.4 Channels, cancellation, priorities, end condition — and the source gap

Channels must be predeclared (`channel_count()` before `add_block`). DECISION:
processing node declares `concurrency` channels (one/slot); end-control block
declares one timer channel. Cancellation then works exactly where the kernel
allows: a node cancelling its own pending completions, or a receiver bumping its
incoming channel to discard queued arrivals. Senders cannot revoke in-flight
transits. `concurrency` < 255 is a validator check. **DECISION D4 priorities:**
`system`=control/end, `completion`=process completions, `arrival`=item arrivals,
`normal`=bookkeeping; `handshake`/`fault` reserved (`fault` if OD-8 goes
event-driven).

End condition: `PublishRequest.end` is an unconstrained object, “absent =
factory default” (`publish.yaml`). DECISION: adapter control block; absent `end`
= run to `queue_empty`; if defined (**OD-9**: e.g. `max_ticks`/`max_events`),
control block `request_stop`s at the limit; CLI normalizes `requested`(control)
and `queue_empty` to success (§5). Never rely on `end_time`.

**OD-1 (blocks Phase 1) — sources/sinks.** The schema has no source/sink kind,
no initial inventory, no generation rate: a literal mapping injects nothing and
dies at `queue_empty` with zero events. Options: (a) `produces`-only process =
self-generating source on its duration/concurrency cadence, unused out-ports =
sink; (b) extend schema with explicit source/initial-holding (spec-fold
decision); (c) external injection (no channel exists). (a) is the only
no-schema-change reading, but this doc **does not choose** — record OD-1 before
Phase 1.

### 1.5 Two-layer validation

Draft `PUT` (`factory-draft.yaml`): structural only, partial work allowed, `422
issues[]{path,code,message}`. Publish: full validation (supported
`schema_version` — v1=1 only; unique node/edge/item-type IDs; unique port IDs
per node; all `PortRef`/`accepts`/`ItemQty` refs resolve; recipe not both-empty;
`lo≤hi`; port directions; `concurrency` within channel bound; self-loop edges
allowed by default). CLI re-validates as backstop (§5); user-facing validation
belongs at publish, never as CLI `model_error`.

## 2. Model JSON ingestion (CMake/Docker)

The CLI reads the frozen `FactoryDef` from `model.json` (runner-written, §5).
Options:

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Vendored single-header** (pinned + licence under `services/sim/third_party/`, CMake `INTERFACE` lib) | No network/package dependency; identical local/CI/Docker builds; version in-tree; builds offline | Deliberate bump/review process; licence file in-tree |
| B. System package (`find_package(nlohmann_json)`) | No vendored code | Varies by distro/image; build stage must install it; reproducibility risk |
| C. Hand-written parser | Zero deps | Escapes/nesting/int64-ranges/duplicate keys — error-prone; maintenance sink |

**DECISION (recommendation): A** — vendored, pinned, licence included, no
`FetchContent`/network at build (matches pinned-toolchain posture, `mise.toml`).
Adding a runtime dependency needs a recorded decision (plan constraint); exact
library/version + A-vs-B is **OD-10**, settled before Phase 1. Parser output =
adapter structs only; publish already validated (§1.5), but malformed/oversized
input must still fail as `model_error` (§5).

## 3. `trace.bin` and `summary.json`

Runner requires both files on exit 0; trace is served only for succeeded runs
(`409` otherwise; `206` Range “via keyframes”, `run-trace.yaml`). Formats are v1
definitions with independent versions. All integers **little-endian**, written
field-by-field (no raw struct dumps — no padding/ABI coupling).

### 3.1 Writer

Kernel has no I/O/observer (§0). DECISION: adapter-side trace sink; blocks
record from `handle()` (+`init`/`finish` lifecycle), so every dispatch is
traceable in v1 without kernel changes. Stale discards appear only as
counters/final record. Kernel observer = future option.

### 3.2 `trace.bin`

Header 64B: `magic "ORBITSIM"(8) | format_version u16=1 | header_bytes u16=64 |
record_bytes u16=40 | flags u16 (bit0=footer present) | tick_us i64 | seed i64 |
reserved 32B`. Records 40B in dispatch order: `time_ticks i64 | seq u64 | kind
u16 (1=dispatch,2=keyframe,3=lifecycle) | priority u8 | channel u8 (255=none) |
target_block u32 (adapter index, model order) | payload_a u64 | payload_b u64`
(§1.3). Lifecycle (`kind=3`): `payload_a`=sub-code (start / end+normalized
reason §5). Keyframes (`kind=2`): `time_ticks`+`seq` of next record, emitted on
time-stride or every-N-records (**OD-11** stride — size vs. seek latency),
enabling Range-resume without scanning from byte 0. Footer (last 32B if flag):
`index_offset u64 | record_count u64 | final_time_ticks i64 | magic(8)`. Readers
accept `format_version` ≤ theirs, reject higher major; additive kinds = minor
bump. Written only on success (§5); partial failure files ignored, never served.

### 3.3 `summary.json` (the `Run.summary` object, currently “Schema TBD”)

```jsonc
{ "schema_version": 1, "seed": 0, "tick_us": 1000,
  "stop_reason": "queue_empty",          // queue_empty|requested|end_condition (normalized §5)
  "detail": "", "final_time_ticks": 0, "final_time_us": 0,
  "events_dispatched": 0, "stale_discarded": 0,
  "rng": "adapter-pinned-name",          // OD-7 identifier
  "nodes": [ { "id": "<uuidv7>", "processed": 0, "produced": 0, "consumed": 0, "expired": 0 } ] }
```

DECISION: no wall-clock anywhere in trace/summary — same model+seed ⇒
byte-identical outputs. Per-node counter set beyond kernel stats: **OD-12**
(keep minimal; per-edge/per-item only if §7 UI needs them). `tick_storm`
recent-events have no file — they surface via stderr (§5).

## 4. Persistence and async lifecycle

Go API + SQLite is sole authority; web/mobile thin clients. Migrations follow
repo rules at implementation (`pnpm db:new <area> …`, one area prefix/table,
never edit merged migrations); register a `sim` area in
`services/api/internal/app/areas.go` **only if** runs persist server-side (plan
U10). Exact table names are Phase-3 detail.

| Entity | Contents | Rules |
| --- | --- | --- |
| Draft | `factory_id`, current `FactoryDef` JSON, `updated_at/by` | One per factory; `GET` 404 if none; `PUT` structural-only. |
| Config | new `config_id` per publish, `factory_id`, frozen JSON, `created_at`, `seed` | Immutable, cache-forever (`config.yaml`); draft edits never mutate configs/runs. |
| Run | new `run_id`, `config_id`, `seed`, `status`, `failure?`, `summary?`, timestamps, trace path/size | `summary`⇔succeeded, `failure`⇔failed (`run.yaml`). Trace bytes on disk under runner workdir, never DB blobs (Range needs the file). |

**Lifecycle:** `status∈{queued,running,succeeded,failed}` (`run.yaml`; plan
prose “done” = shorthand — **DECISION: keep schema’s `succeeded`**, renaming is
gratuitous churn in the fold). Publish → config+run(`queued`), `201
{config_id,run_id}` immediately → background worker → `running` → `succeeded`
(summary stored, trace finalized) | `failed` (terminal; trace never served,
`409`). Concurrency bound/queue depth + stuck-`running` recovery on restart:
**OD-13** (decide before Phase 3; single-replica SQLite/Q12 frames in-process
workers). Re-run existing config without re-publishing: **OD-14**.

**Timeout/failure mapping** (from `runner.go`): exit2→`model_error`;
exit3→`tick_storm`; context deadline (`Runner.Timeout`)→`timeout`;
exit0-but-missing-output or other codes→`internal_error`; unstartable
binary→wrapped error (not `Failure`) — handler stores `failed/internal_error`
but logs distinctly (config bug, §6).

**runID sanitization (DECISION, pre-wiring requirement):**
`filepath.Join(WorkDir,"runs",runID)` currently trusts `runID`. Validate against
`StableId` UUIDv7 pattern (lowercase canonical; reject empty/`..`/separators)
before any join, on write *and* read paths. IDs are server-generated;
`parameters/run-id.yaml` declares the schema but enforcement is the handler’s
job.

## 5. CLI contract (exactly matching `runner.go`)

```
sim --model <workdir>/runs/<runID>/model.json --seed <int64 decimal> --out <workdir>/runs/<runID>
```

(`runner.go:52-56`; binary name `sim` per CMake.) `--model`: `FactoryDef` JSON
file. `--out`: runner pre-creates dir; CLI creates if absent. **Exit 0** ⇒ both
`<out>/trace.bin` (§3.2) and `<out>/summary.json` (§3.3) written (absence ⇒
runner `internal_error`). Stdout ignored by runner; stderr capped at 16KiB and
used verbatim as failure `message` — put the one actionable message there.
**DECISION exit codes:** `0`=success (`queue_empty`, or control-block
`requested` §1.4); `2`=`model_error` (unreadable/malformed/unsupported model,
validation failure, kernel `model_error`, bad flags/`--seed`); `3`=`tick_storm`
(message includes cap + recent tail); `1`=other/internal
(runner→`internal_error`; avoid for input problems — use 2). Timeout: no CLI
handling (runner kills on deadline, checked before exit mapping). Determinism:
same bytes+seed ⇒ identical outputs; node order in summary = model order.

## 6. Packaging into the API image (sketch)

Today (`services/api/Dockerfile`): context=`services/api` only, Go stage →
distroless-static nonroot final, `/data` chowned 65532. Sim source
(`services/sim/`) is **outside that context** — packaging needs a context
change: (1) context→repo root (+`.dockerignore` hygiene; compose/CI invocations
updated, U15 Docker jobs = proof); (2) stage `sim-build` (pinned CMake image):
copy `services/sim/`, `SIM_BUILD_TESTS=OFF`, build `sim`, link static
(`-static-libgcc -static-libstdc++` min.) for distroless; (3) Go stage
unchanged; (4) final: copy `/sim` beside `/api`; runner workdir under `/data`
(e.g. `SIM_WORK_DIR=/data/sim`, chowned 65532 in-image). **DECISION:** API reads
`SIM_BINARY`/`SIM_WORK_DIR`/`SIM_TIMEOUT`, **fails fast at startup** if binary
missing/non-executable or timeout≤0 (“never ship a handler whose binary is
absent”, U10); defaults (esp. timeout number): **OD-15**. Rejected: CI-artifact
prebuilt binary (supply-chain/reproducibility) and sidecar image (breaks
single-replica Q12 topology). Verify by exec-form probe of `/sim` in the final
image in CI (distroless has no shell).

## 7. Editor UX — open questions (deferred, no position taken)

Q9 reserves these; its recorded outcome must name editor interaction, validation
presentation, draft-vs-published, and run display before build. **OD-16**
editor: generated form vs. graph builder (`LayoutDef` hints graph, unused by
kernel) vs. raw JSON — plus the named v1 user/workflow Q9 requires. **OD-17**
validation: inline per-field from `issues[]{path,code,message}` (e.g.
`nodes[3].process.duration.hi`) vs. flat list; draft-save vs. publish surfacing.
**OD-18** draft/published divergence visibility; run history attached to factory
vs. config. **OD-19** results: summary cards vs. trace playback/scrubbing (§3
Range+keyframes enable it); `queued/running` polling cadence; `failed`
presentation for the three codes (stderr text only — author expectations). OD-14
(§4) also lands here. Descope arm: shared descope presentation rule, production
page states not-in-v1 honestly.

## 8. Phased sequence (test seam gates each phase; `kernel_test` stays green throughout)

| Phase | Work | Gate |
| --- | --- | --- |
| 0 Definitions | Adopt this doc; record OD-1…19 (min. OD-1,5–10,13) in plan Open Questions; fix `duration.yaml` TBD comment. Stop/re-plan if not estimable (U10). | Reviewed decision record. |
| 1 Adapter | `services/sim/src/model/`: parser (§2), validator (§1.5), blocks/side-tables/RNG (OD-7), links `sim::kernel`. No CLI/API change. | Plain-assert `ctest` tests (existing style): golden models — pass-through, fixed/uniform, concurrency, holding order, recipe, same-seed determinism. |
| 2 CLI | Real `main.cpp` (§5), trace sink (§3), summary (§3.3), exit mapping. | Exit0+parseable files; malformed→2; storm fixture→3; byte-identical reruns. |
| 3 API | Fold root `api-spec/`→`packages/api-spec/src/` (rewrite-check: root 3.0.3 vs canonical 3.1), `pnpm gen` + breaking check; migrations; handlers; wire runner (sanitize §4, fail-fast §6); delete root `api-spec/`,`api.gen.go`, stray lockfile. | Go tests: draft round-trip+structural 422; publish 422 `issues[]`; lifecycle with stub binary + one real-binary test; trace `409`/`206`; traversal rejected; timeout→`failed/timeout`. Gen drift-free. |
| 4 Packaging | §6 Dockerfile/compose/CI. | CI Docker job builds image, probes `/sim`, publish→run smoke (or recorded local-unavailable + CI evidence). |
| 5 Web | `features/production/` per OD-16…19 only. | Smoke: draft→publish→run→status→summary/trace; typecheck/build. No web start before OD-16 recorded. |

Descope arm: Phases 1–5 skipped; honest not-in-v1 page, stray root files
deleted/moved with note, kernel tests remain the shipped surface.

## Open decisions register

| ID | Decision | Blocks |
| --- | --- | --- |
| OD-1 | Sources/sinks + initial inventory (§1.4) | Phase 1 |
| OD-2 | Edge blocks if edges gain capacity (§1.1; D1 stands) | Phase 1 |
| OD-3 | `accepts` mismatch: drop/queue/error (§1.1) | Phase 1 |
| OD-4 | Holding-full behaviour; concurrency vs. channels (§1.1) | Phase 1 |
| OD-5 | Recipe timing; no-recipe identity (§1.2) | Phase 1 |
| OD-6 | `quantity>1` batch vs. split (§1.2) | Phase 1 |
| OD-7 | RNG algorithm + summary pin (§1.2) | Phase 1 |
| OD-8 | Expiry: lazy-drop vs. fault vs. `model_error` (§1.2) | Phase 1 if tracking in v1 |
| OD-9 | `PublishRequest.end` shape (§1.4) | Phases 1/3 |
| OD-10 | JSON vendoring library/version vs. system pkg (§2) | Phase 1 |
| OD-11 | Trace keyframe stride (§3.2) | Phase 2 |
| OD-12 | Per-node summary counters (§3.3) | Phases 2/3 |
| OD-13 | Run concurrency; stuck-`running` recovery (§4) | Phase 3 |
| OD-14 | Re-run config without re-publish (§4/§7) | Phases 3/5 |
| OD-15 | `SIM_*` defaults esp. timeout (§6) | Phase 4 |
| OD-16…19 | Editor, validation UX, draft/published UX, results display (§7, =Q9) | Phase 5 |
