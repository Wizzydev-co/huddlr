# Huddlr: one image that runs the API + Socket.IO server and serves the built web client.
# Build:  docker build -t huddlr .
# Run:    docker run -p 4000:4000 -e DATABASE_URL=postgresql://... -e JWT_SECRET=... -e LIVEKIT_URL=wss://... -e LIVEKIT_API_KEY=... -e LIVEKIT_API_SECRET=... huddlr

# ---------- Build ----------
FROM node:24-slim AS build
WORKDIR /app
# Build tools in case a native module (better-sqlite3, dev only) has no prebuilt binary.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies first so this layer is cached until a package.json changes.
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
COPY e2e/package.json e2e/
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN npm ci --no-audit --no-fund

COPY . .
# Generate the PostgreSQL Prisma client (the URL only selects the schema; nothing connects to it).
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
# Same-origin by default: the server serves the client, so the client needs no API URL.
ARG VITE_API_URL=""
ARG VITE_SOCKET_URL=""
RUN npm run build -w server && npm run build -w client

# ---------- Run ----------
FROM node:24-slim
WORKDIR /app
# Prisma's migration engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=4000 \
    SERVE_CLIENT=/app/client/dist
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json /app/server/prisma.config.ts ./server/
COPY --from=build /app/server/prisma ./server/prisma
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Apply any pending database migrations, then start the server. `exec` makes node PID 1,
# so it receives the host's SIGTERM and shuts down gracefully.
WORKDIR /app/server
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && exec node dist/index.js"]
