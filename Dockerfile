FROM node:22-bookworm-slim

# The browser that the bot controls, with fonts for Hindi and other Indian languages.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium fonts-noto-core git \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY backend ./backend
RUN ln -s /app/backend/bin/samarthya.js /usr/local/bin/samarthya \
 && mkdir -p /data/config /data/files && chown -R node:node /data

# Chromium cannot create its own sandbox in a container, so the container itself is the boundary.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5000 SAMARTHYA_HOME=/data/config WORKSPACE_PATH=/data/files BROWSER_NO_SANDBOX=true
USER node
VOLUME /data
EXPOSE 5000
HEALTHCHECK --interval=30s --start-period=30s CMD node -e "fetch('http://127.0.0.1:5000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "backend/server.js"]
