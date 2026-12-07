SPEC_DIR   := packages/api-spec
SPEC_ENTRY := src/openapi.yaml
BUNDLE     := $(SPEC_DIR)/dist/openapi.yaml

SIM_SRC    := services/sim
SIM_BUILD  := $(SIM_SRC)/build
SIM_BIN    := $(abspath $(SIM_BUILD)/src/cli/factory_cli)

PORT       ?= 8080
WEB_ORIGIN ?= http://localhost:3000

.PHONY: spec-lint spec-bundle gen-go gen-ts gen clean help
.PHONY: setup build build-sim test run run-api run-web

help:
	@echo "spec-lint    lint the split OpenAPI spec"
	@echo "spec-bundle  lint, then bundle into $(BUNDLE)"
	@echo "gen-go       generate the Go server code from the bundle"
	@echo "gen-ts       generate the TypeScript client from the bundle"
	@echo "gen          run everything"
	@echo "setup        install toolchains hint + JS deps"
	@echo "build-sim    configure + build the C++ simulator CLI"
	@echo "build        build-sim + all JS/Go apps (turbo build)"
	@echo "test         lint + typecheck + test + build (what CI runs)"
	@echo "run-api      build-sim, then run only the Go API with SIM_BINARY set"
	@echo "run-web      run only the Next.js web app"
	@echo "run          build-sim, then run API + web together (Ctrl+C stops both)"
	@echo "clean        remove local build output"

spec-lint:
	pnpm --filter @orbit/api-spec lint

spec-bundle:
	pnpm --filter @orbit/api-spec generate

gen-go: spec-bundle
	pnpm --filter api generate

gen-ts: spec-bundle
	pnpm --filter @orbit/api-client generate

gen: gen-go gen-ts

setup:
	mise install
	pnpm install

build-sim:
	cmake -S $(SIM_SRC) -B $(SIM_BUILD) -DSIM_BUILD_TESTS=ON
	cmake --build $(SIM_BUILD)

build: build-sim
	pnpm build

test:
	pnpm gen && pnpm turbo run lint typecheck test build

run-api: build-sim
	SIM_BINARY="$(SIM_BIN)" ALLOWED_ORIGINS="$(WEB_ORIGIN)" PORT="$(PORT)" pnpm --filter api run dev

run-web:
	pnpm --filter web run dev

run: build-sim
	SIM_BINARY="$(SIM_BIN)" ALLOWED_ORIGINS="$(WEB_ORIGIN)" PORT="$(PORT)" pnpm dev:web

clean:
	rm -rf services/api/bin services/sim/build
