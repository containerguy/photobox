# Fotobox: Backend und Web-UI in einem Container.
# Der SELPHY wird über WLAN direkt per IPP angesprochen. Im Container läuft kein CUPS,
# er braucht keine Geräte, kein USB, keine Sonderrechte und läuft als normaler Benutzer.

FROM node:22-bookworm-slim AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
# DejaVu als Ersatzschrift. Die Schriften der Banner liegen in backend/fonts.
# Sicherheitsupdates des Basis-Images einspielen. npm, yarn und corepack braucht die Fotobox im Betrieb nicht.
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
ENV NODE_ENV=production FOTOBOX_DATA_DIR=/data FOTOBOX_PORT=3000 FOTOBOX_PRINT_MODE=ipp
USER node
WORKDIR /app/backend
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.FOTOBOX_PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "src/server.js"]
