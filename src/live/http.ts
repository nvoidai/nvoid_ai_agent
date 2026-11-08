import express from "express";
import { authorized, keyOk, rateOk, signToken } from "./auth.js";
import { liveSearch } from "./engine.js";
import { parseLiveParams } from "./ws.js";
import { SOURCES } from "./sources.js";

export const liveRoutes = express.Router();

// Your backend (holds the API key) hands the browser a 5-minute token.
liveRoutes.post("/live/token", (req, res) => keyOk(req.header("x-api-key")) ? res.json({ token: signToken(), expiresInSec: 300 }) : res.status(401).json({ error: "unauthorized" }));
liveRoutes.get("/live/sources", (req, res) => authorized(String(req.query.token ?? ""), req.header("x-api-key")) ? res.json(SOURCES.map((s) => ({ id: s.id, name: s.name }))) : res.status(401).json({ error: "unauthorized" }));

/** Server-Sent Events fallback (EventSource): GET /live?title=java developer&city=delhi&token=... */
liveRoutes.get("/live", (req, res) => {
  if (!authorized(String(req.query.token ?? ""), req.header("x-api-key") ?? req.query.key)) return res.status(401).json({ error: "unauthorized" });
  const params = parseLiveParams(req.query);
  if (typeof params === "string") return res.status(400).json({ error: params });
  if (!rateOk(String(req.ip))) return res.status(429).json({ error: "rate limit: too many searches" });

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  const ctl = new AbortController();
  const beat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 15_000);
  res.on("close", () => {
    if (!res.writableEnded) ctl.abort();
  });
  liveSearch(params, (e) => {
    if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  }, ctl.signal)
    .catch((e) => {
      if (!res.writableEnded) res.write(`event: error\ndata: ${JSON.stringify({ type: "error", error: String(e?.message ?? e) })}\n\n`);
    })
    .finally(() => { clearInterval(beat); if (!res.writableEnded) res.end(); });
});
