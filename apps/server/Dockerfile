# syntax=docker/dockerfile:1
# One image for the roles api, realtime and worker, including the web client. The build context is the root
# of the repository: docker build -f apps/server/Dockerfile --build-arg BUILD=<id> .
# For several platforms (release workflow), the client and the server are built on the platform of the build machine:
# the client is the same for all, and Go compiles for the target platform itself.
# Every base image is named by its digest as well, which Dependabot keeps up to date (.github/dependabot.yml): a tag can
# point elsewhere tomorrow. `task images:check` refuses one without.

FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS web
WORKDIR /src/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY apps/web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS server
WORKDIR /src/apps/server
COPY apps/server/go.mod apps/server/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/server/ ./
# The build identifier: the client compares it with its own and reloads when they differ. Without it, all
# images would report the same default, and no tab would ever notice a new release.
ARG BUILD
RUN test -n "${BUILD}" || { echo "BUILD is missing: docker build --build-arg BUILD=<id>" >&2; exit 1; }
ARG TARGETOS
ARG TARGETARCH
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath \
    -ldflags "-s -w -X github.com/u-nik/nacho-chat/apps/server/internal/buildinfo.Build=${BUILD}" \
    -o /out/nacho ./cmd/nacho

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --from=server /out/nacho /app/nacho
COPY --from=web /src/apps/web/dist /app/web
ENV NACHO_WEB_DIR=/app/web
ENTRYPOINT ["/app/nacho"]
