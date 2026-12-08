import { existsSync } from "node:fs";
import http, { type IncomingMessage } from "node:http";
import path from "node:path";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { Server } from "socket.io";
import { authRouter, loadUser } from "./auth.js";
import { CLIENT_ORIGINS, IS_POSTGRES, IS_PRODUCTION, LIVEKIT, PORT, SERVE_CLIENT, TRUST_PROXY } from "./config.js";
import { prisma } from "./db.js";
import { describeMedia } from "./livekit.js";
import { meetingsRouter } from "./meetings.js";
import { registerSignaling } from "./signaling.js";

/** True for the configured client origins, and for this server's own origin (when it serves the client). */
function isAllowedOrigin(origin: string, req: IncomingMessage): boolean {
  if (CLIENT_ORIGINS.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", TRUST_PROXY);

const clientDir = SERVE_CLIENT ? path.resolve(SERVE_CLIENT) : null;
if (clientDir && !existsSync(path.join(clientDir, "index.html"))) {
  console.error(`[server] SERVE_CLIENT is set but ${clientDir}/index.html doesn't exist. Build the client first.`);
  process.exit(1);
}

const socketOrigins = CLIENT_ORIGINS.map((o) => o.replace(/^http/, "ws"));
// The browser talks to LiveKit directly: its WebSocket, plus HTTPS for LiveKit Cloud's region lookup.
const liveKitOrigins = LIVEKIT
  ? [new URL(LIVEKIT.url).origin, new URL(LIVEKIT.url.replace(/^ws/, "http")).origin].concat(
      /\.livekit\.cloud$/.test(new URL(LIVEKIT.url).hostname) ? ["wss://*.livekit.cloud", "https://*.livekit.cloud"] : [],
    )
  : [];
app.use(
  helmet({
    // Only matters when this server also serves the web app.
    contentSecurityPolicy: clientDir
      ? {
          useDefaults: true,
          directives: {
            "default-src": ["'self'"],
            "script-src": ["'self'"],
            // React sets some inline style attributes.
            "style-src": ["'self'", "'unsafe-inline'"],
            "img-src": ["'self'", "data:", "blob:"],
            "media-src": ["'self'", "data:", "blob:", "mediastream:"],
            "connect-src": ["'self'", ...CLIENT_ORIGINS, ...socketOrigins, ...liveKitOrigins],
            "font-src": ["'self'", "data:"],
            "object-src": ["'none'"],
            "frame-ancestors": ["'none'"],
            "upgrade-insecure-requests": null, // the host already forces HTTPS; this would break http://localhost
          },
        }
      : false,
    crossOriginEmbedderPolicy: false,
  }),
);
// Only this site may ask for the camera, mic or screen.
app.use((_req, res, next) => {
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=()");
  next();
});

app.use(
  "/api",
  cors({
    origin: (origin, callback) => callback(null, !origin || CLIENT_ORIGINS.includes(origin)),
    credentials: true,
  }),
);
app.use(express.json({ limit: "16kb" }));

app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "database unavailable" });
  }
});

app.use("/api", loadUser);
app.use("/api/auth", authRouter);
app.use("/api/meetings", meetingsRouter);
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

// The built web client, with every other path falling back to index.html (client-side routes).
if (clientDir) {
  app.use(
    "/assets",
    express.static(path.join(clientDir, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }),
  );
  app.use(express.static(clientDir, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/(api|socket\.io)\/).*/, (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(clientDir, "index.html"));
  });
}

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if ((err as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON." });
    return;
  }
  if ((err as { status?: number }).status === 404) {
    res.status(404).end();
    return;
  }
  console.error("[http] unhandled error", err);
  res.status(500).json({ error: "Something went wrong." });
};
app.use(onError);

const server = http.createServer(app);

const io: Parameters<typeof registerSignaling>[0] = new Server(server, {
  cors: { origin: CLIENT_ORIGINS, methods: ["GET", "POST"], credentials: true },
  // Browsers always send Origin. Refuse other sites so they can't ride on a user's session.
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    callback(null, !origin || isAllowedOrigin(origin, req));
  },
  // Notice dead connections (closed laptops, lost mobile signal) within ~20 seconds.
  pingInterval: 10_000,
  pingTimeout: 10_000,
  maxHttpBufferSize: 64 * 1024,
});

registerSignaling(io);

server.listen(PORT, () => {
  console.log(
    `[server] listening on port ${PORT} (${IS_PRODUCTION ? "production" : "development"}, ${IS_POSTGRES ? "PostgreSQL" : "SQLite"}, ` +
      `origins: ${CLIENT_ORIGINS.join(", ") || "same-origin only"}${clientDir ? ", serving the web client" : ""})`,
  );
  console.log(`[server] media: ${describeMedia()}`);
});

// Hosts send SIGTERM before replacing the server: stop taking connections, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(`[server] ${signal} received, shutting down`);
    io.close();
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
