FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder
WORKDIR /app
COPY package.json tsconfig.json vite.config.ts index.html ./
COPY dist/shell_bundle.json ./dist/shell_bundle.json
COPY src ./src
COPY public ./public
COPY reverse/03_rcc_unpacked_resources ./reverse/03_rcc_unpacked_resources
COPY reverse/06_embedded_qrc_in_macho ./reverse/06_embedded_qrc_in_macho
COPY reverse/08_engine_data_themes_fonts_dicts/fonts ./reverse/08_engine_data_themes_fonts_dicts/fonts
RUN npm config set registry https://registry.npmmirror.com && \
    npm install --no-audit --no-fund && \
    npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS go-builder
WORKDIR /build/server
ENV GOPROXY=https://goproxy.cn,direct
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/docspace-server ./cmd/docspace-server

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata && \
    addgroup -g 10001 -S docspace && \
    adduser -u 10001 -S -G docspace -h /srv/docspace docspace && \
    mkdir -p /srv/docspace/data/blobs /srv/docspace/web && \
    chown -R docspace:docspace /srv/docspace
WORKDIR /srv/docspace
COPY --from=go-builder --chown=docspace:docspace /out/docspace-server /usr/local/bin/docspace-server
COPY --from=web-builder --chown=docspace:docspace /app/dist/web /srv/docspace/web
ENV DOCSPACE_ENV=production \
    DOCSPACE_HTTP_ADDR=0.0.0.0:8080 \
    DOCSPACE_WEB_DIST_DIR=/srv/docspace/web \
    DOCSPACE_STORAGE_DIR=/srv/docspace/data/blobs
USER docspace:docspace
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/api/v1/health || exit 1
CMD ["/usr/local/bin/docspace-server"]
