# Count Me In: web app + API in one small image.
#   docker build -t count-me-in . && docker run -p 8787:8787 -e DATABASE_URL=postgres://… count-me-in
# Without DATABASE_URL it uses embedded Postgres (PGlite) in /data — mount a volume there to keep it.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# EXPO_PUBLIC_* values are baked into the web bundle at build time (optional for the web: it uses its own origin).
ARG EXPO_PUBLIC_WEB_URL=""
ENV EXPO_PUBLIC_WEB_URL=$EXPO_PUBLIC_WEB_URL
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787 PGLITE_DIR=/data/pglite OUTBOX_DIR=/data/outbox WEB_DIR=/app/dist
# Only the embedded-Postgres fallback is installed here; everything else is bundled into dist-server.
RUN echo '{"type":"module","private":true}' > package.json && npm install --no-audit --no-fund @electric-sql/pglite@0.6.3
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 8787
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist-server/index.mjs"]
