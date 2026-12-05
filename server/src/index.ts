import http from "node:http";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { Server } from "socket.io";
import { authRouter, loadUser } from "./auth.js";
import { CLIENT_URL, IS_PRODUCTION, PORT } from "./config.js";
import { meetingsRouter } from "./meetings.js";
import { registerSignaling } from "./signaling.js";

const app = express();
if (IS_PRODUCTION) app.set("trust proxy", 1);
app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json({ limit: "16kb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.use("/api", loadUser);
app.use("/api/auth", authRouter);
app.use("/api/meetings", meetingsRouter);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if ((err as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON." });
    return;
  }
  console.error("[http] unhandled error", err);
  res.status(500).json({ error: "Something went wrong." });
};
app.use(onError);

const server = http.createServer(app);

const io: Parameters<typeof registerSignaling>[0] = new Server(server, {
  cors: { origin: CLIENT_URL, methods: ["GET", "POST"], credentials: true },
  // Browsers always send Origin. Refuse other sites so they can't ride on a user's session cookie.
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    callback(null, !origin || origin === CLIENT_URL);
  },
});

registerSignaling(io);

server.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT} (CORS origin: ${CLIENT_URL})`);
});
