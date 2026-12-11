# Build context: repository root. The image ships both the Go API and
# the vendored factory_core simulator CLI (services/sim), which the API
# launches for the simulation playground endpoints.
FROM cmake:3.30 AS sim-build
WORKDIR /src
COPY services/sim ./services/sim
RUN cmake -S services/sim -B /build -DSIM_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_CXX_FLAGS="-static-libgcc -static-libstdc++" \
 && cmake --build /build --target factory_cli -j"$(nproc)"

FROM golang:1.27 AS build
WORKDIR /src
COPY services/api/go.mod services/api/go.sum ./
RUN go mod download
COPY services/api ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api
# Folder for the SQLite file, writable by the distroless nonroot user (65532).
RUN mkdir -p /out/data

# distroless/base (not static): factory_cli links glibc dynamically
# (libstdc++/libgcc are linked statically above); the Go binary is
# unaffected either way.
FROM gcr.io/distroless/base-debian13:nonroot
COPY --from=build /out/api /api
COPY --from=sim-build /build/cli/factory_cli /factory_cli
COPY --from=build --chown=65532:65532 /out/data /data
# Production defaults so the image runs standalone on any container platform:
# ORBIT_ENV is required (unset fails closed) and cross-origin browser access is
# off unless ALLOWED_ORIGINS is set. Override with `-e ORBIT_ENV=dev` locally,
# or mount a volume at /data so the SQLite file survives restarts.
ENV PORT=8080 ORBIT_ENV=prod ALLOWED_ORIGINS="" DB_PATH=/data/orbit.db FACTORY_SIMULATOR_CLI=/factory_cli
EXPOSE 8080
ENTRYPOINT ["/api"]
