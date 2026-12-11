# Build context: services/api
FROM golang:1.27 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api
# Folder for the SQLite file, writable by the distroless nonroot user (65532).
RUN mkdir -p /out/data

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/api /api
COPY --from=build --chown=65532:65532 /out/data /data
# Production defaults so the image runs standalone on any container platform:
# ORBIT_ENV is required (unset fails closed) and cross-origin browser access is
# off unless ALLOWED_ORIGINS is set. Override with `-e ORBIT_ENV=dev` locally,
# or mount a volume at /data so the SQLite file survives restarts.
ENV PORT=8080 ORBIT_ENV=prod ALLOWED_ORIGINS="" DB_PATH=/data/orbit.db
EXPOSE 8080
ENTRYPOINT ["/api"]
