# syntax=docker/dockerfile:1
# Ein Image für die Rollen api, realtime und worker samt Web-Client. Build-Kontext ist die Wurzel des
# Repositorys: docker build -f apps/server/Dockerfile --build-arg BUILD=<kennung> .

FROM node:22-alpine AS web
WORKDIR /src/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY apps/web/ ./
RUN npm run build

FROM golang:1.27.4-alpine AS server
WORKDIR /src/apps/server
COPY apps/server/go.mod apps/server/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/server/ ./
# Die Kennung des Builds: Der Client vergleicht sie mit seiner eigenen und lädt bei Abweichung neu. Ohne
# sie meldeten alle Images dieselbe Vorgabe, und kein Tab bemerkte je ein neues Release.
ARG BUILD
RUN test -n "${BUILD}" || { echo "BUILD fehlt: docker build --build-arg BUILD=<kennung>" >&2; exit 1; }
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath \
    -ldflags "-s -w -X github.com/u-nik/nacho-chat/apps/server/internal/buildinfo.Build=${BUILD}" \
    -o /out/nacho ./cmd/nacho

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/nacho /app/nacho
COPY --from=web /src/apps/web/dist /app/web
ENV NACHO_WEB_DIR=/app/web
ENTRYPOINT ["/app/nacho"]
