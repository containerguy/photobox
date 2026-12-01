# Photobox: backend and web UI in one container.
# The printer is addressed directly via IPP over the network. No CUPS runs in the container;
# it needs no devices, no USB, no special privileges and runs as a normal user.

FROM node:24-bookworm-slim AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:24-bookworm-slim
# DejaVu as fallback font. The banner fonts live in backend/fonts.
# Apply security updates of the base image. The Photobox does not need npm, yarn or corepack at runtime.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=deps --chown=node:node /app/backend/node_modules ./backend/node_modules
COPY --chown=node:node backend ./backend
COPY --chown=node:node frontend ./frontend
# Only fill environment variables that are unset (see backend/src/config.js), so .env and old FOTOBOX_* values win
ENV NODE_ENV=production PHOTOBOX_DEFAULTS="PHOTOBOX_DATA_DIR=/data PHOTOBOX_PORT=3000 PHOTOBOX_PRINT_MODE=ipp"
USER node
WORKDIR /app/backend
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PHOTOBOX_PORT||process.env.FOTOBOX_PORT||((process.env.PHOTOBOX_DEFAULTS||'').match(/PHOTOBOX_PORT=(\\d+)/)||[])[1]||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "src/server.js"]
