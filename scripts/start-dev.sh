#!/usr/bin/env zsh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_DIR="${ROOT_DIR}/server"
SERVER_BIN="${SERVER_DIR}/bin/docspace-server"
BACKEND_ADDR="${DOCSPACE_HTTP_ADDR:-127.0.0.1:8090}"

mkdir -p "${SERVER_DIR}/bin"

if [[ ! -x "${SERVER_BIN}" ]] || [[ "${FORCE_REBUILD_SERVER:-0}" == "1" ]]; then
  echo "[start-dev] 正在编译 Go 协作后端..."
  (cd "${SERVER_DIR}" && go build -o "${SERVER_BIN}" ./cmd/docspace-server)
fi

cleanup() {
  echo ""
  echo "[start-dev] 正在停止前后端服务..."
  if [[ -n "${BACKEND_PID:-}" ]]; then
    kill "${BACKEND_PID}" 2>/dev/null || true
  fi
  if [[ -n "${FRONTEND_PID:-}" ]]; then
    kill "${FRONTEND_PID}" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "[start-dev] 启动 Go 协作后端 (${BACKEND_ADDR})..."
(cd "${SERVER_DIR}" && DOCSPACE_HTTP_ADDR="${BACKEND_ADDR}" "${SERVER_BIN}") &
BACKEND_PID=$!

echo "[start-dev] 启动 Vite 前端开发服务器 (http://localhost:8080)..."
(cd "${ROOT_DIR}" && npm run dev) &
FRONTEND_PID=$!

echo "[start-dev] 双服务已启动，按 Ctrl+C 可一键同时停止。"
wait "${BACKEND_PID}" "${FRONTEND_PID}"
