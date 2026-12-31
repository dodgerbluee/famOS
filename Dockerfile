# --- Stage 1: Build frontend ---
FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend
WORKDIR /app/web
ARG APP_VERSION=dev
ENV VITE_APP_VERSION=$APP_VERSION
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ .
RUN npm run build

# --- Stage 2: Build Go backend ---
FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS backend
WORKDIR /app/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ .
ARG TARGETOS TARGETARCH
# VERSION is the release number. APP_VERSION is its older name, which may also hold a commit.
ARG VERSION=dev
ARG APP_VERSION=
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags "-s -w -X github.com/sandershome/server/internal/version.number=$VERSION -X github.com/sandershome/server/internal/version.older=$APP_VERSION" \
    -o sandershome ./cmd/sandershome/

# --- Stage 3: Runtime ---
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata su-exec \
    && adduser -D -H -u 10001 app && mkdir /data && chown app:app /data
WORKDIR /app
COPY --from=backend /app/server/sandershome .
COPY --from=frontend /app/web/dist ./web/dist
COPY LICENSE NOTICE ./
COPY docker-entrypoint.sh /usr/local/bin/

ENV PORT=8080 \
    DATABASE_PATH=/data/sandershome.db \
    STATIC_DIR=/app/web/dist \
    TZ=UTC

ARG VERSION=dev
LABEL org.opencontainers.image.licenses=PolyForm-Noncommercial-1.0.0 \
      org.opencontainers.image.version=$VERSION

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

# Starts as root only to take over an older volume, then runs as "app".
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
