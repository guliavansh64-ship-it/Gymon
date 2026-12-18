#!/bin/sh
# One container, two processes: the API on loopback :3000, nginx on the platform's $PORT.
set -eu
export PORT="${PORT:-10000}"
export DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR" /run/nginx
envsubst '${PORT}' < /etc/nginx/http.d/default.conf.template > /etc/nginx/http.d/default.conf
# server.js reads PORT too; pin the API's own port so it cannot collide with nginx.
PORT=3000 node /app/server.js &
exec nginx -g 'daemon off;'
