FROM golang:1.25-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X github.com/sandershome/server/internal/version.number=$VERSION" -o sandershome ./cmd/sandershome/

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata su-exec \
    && adduser -D -H -u 10001 app && mkdir /data && chown app:app /data
WORKDIR /app
COPY --from=builder /app/sandershome .
COPY docker-entrypoint.sh /usr/local/bin/
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8080}/healthz" || exit 1
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
