# Build context: repo root (docker build -f services/api/Dockerfile .)
# The simulator CLI lives in services/sim; the Go API in services/api.
FROM gcc:14-bookworm AS sim-build
RUN apt-get update && apt-get install -y --no-install-recommends cmake && rm -rf /var/lib/apt/lists/*
WORKDIR /src/sim
COPY services/sim/CMakeLists.txt ./CMakeLists.txt
COPY services/sim/include ./include
COPY services/sim/src ./src
COPY services/sim/tests ./tests
COPY services/sim/testdata ./testdata
RUN cmake -S . -B build -DSIM_BUILD_TESTS=OFF && cmake --build build --config Release

FROM golang:1.27 AS api-build
WORKDIR /src
COPY services/api/go.mod services/api/go.sum ./services/api/
WORKDIR /src/services/api
RUN go mod download
COPY services/api ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api

FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=api-build /out/api /api
COPY --from=sim-build /src/sim/build/src/cli/factory_cli /factory_cli
ENV PORT=8080 SIM_BINARY=/factory_cli
EXPOSE 8080
ENTRYPOINT ["/api"]
