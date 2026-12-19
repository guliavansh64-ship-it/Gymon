# GymOn on Render (and any one-container host): the frontend build and the Node API served
# on ONE port by nginx, so the whole app lives on a single HTTPS origin, as passkeys need.
# Build from the repo root: docker build .  (Render picks this up automatically.)

# --- 1. Build the React frontend (same layout as web/Dockerfile) ---
FROM node:26-alpine AS build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --ignore-scripts
# The Coach's runtime-neutral core is imported from frontend/src via relative paths.
COPY api/coach/core/ /app/api/coach/core/
COPY frontend/ ./
RUN npm run build

# --- 2. One runtime: Node API + nginx static/proxy on $PORT ---
FROM node:26-alpine
RUN apk add --no-cache nginx gettext && adduser -D -H -s /sbin/nologin coach
WORKDIR /app
COPY api/package.json api/package-lock.json* ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force
# Same module list as api/Dockerfile.
COPY api/server.js api/push-messages.js api/nudge.js api/nudge-copy.js api/wrapped.js api/wrapped-copy.js api/checkin-reminder.js api/checkin-copy.js api/verify-error.js api/password.js api/rate-limit.js api/passkeys-store.js api/device-link.js api/watch-relay.js api/media.js api/queue.js api/sync-stamps.js api/durable.js api/admin-socket.js api/admin-auth.js api/recover.js api/net-guard.js api/permissions.js api/consent.js api/share-log.js api/tokens.js api/oauth.js api/budgets.js api/role-claims.js api/origin.js api/email-code.js ./
COPY api/coach ./coach
COPY api/library ./library
COPY api/notifications ./notifications
COPY api/subscriptions ./subscriptions
COPY api/admin ./admin
COPY api/oidc ./oidc
COPY api/integrations ./integrations
COPY api/trainers ./trainers
COPY api/sources ./sources
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY catalogue/media/ /usr/share/nginx/html/exercise-media/
COPY deploy/render/nginx.conf.template /etc/nginx/http.d/default.conf.template
COPY --chmod=755 deploy/render/start.sh /start.sh
ENV NODE_ENV=production
ENV DATA_DIR=/data
EXPOSE 10000
CMD ["/start.sh"]
