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
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -o sandershome ./cmd/sandershome/

# --- Stage 3: Runtime ---
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=backend /app/server/sandershome .
COPY --from=frontend /app/web/dist ./web/dist

ENV PORT=8080 \
    DATABASE_PATH=/data/sandershome.db \
    STATIC_DIR=/app/web/dist \
    TZ=UTC

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["./sandershome"]
