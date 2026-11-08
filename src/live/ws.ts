import type { IncomingMessage, Server } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { authorized, rateOk } from "./auth.js";
import { liveSearch, type LiveParams } from "./engine.js";

export function parseLiveParams(m: any): LiveParams | string {
  const title = String(m?.title ?? "").trim();
  if (!title) return "title is required";
  if (title.length > 100) return "title too long";
  return {
    title, city: m.city ? String(m.city).slice(0, 80) : undefined, includeRemote: m.remote !== false,
    experienceYears: m.experience !== undefined ? Number(m.experience) : undefined, minScore: m.minScore !== undefined ? Number(m.minScore) : 0,
    pool: m.pool === true || m.pool === "true", sources: Array.isArray(m.sources) ? m.sources.map(String) : typeof m.sources === "string" && m.sources ? m.sources.split(",") : undefined,
  };
}
const clientOf = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?");

/**
 * WebSocket endpoint  ws://host/ws?token=...   (or ?key=... from your own backend)
 *   -> {"type":"search","id":"1","title":"java developer","city":"delhi","pool":true}
 *   <- {"type":"started"|"jobs"|"source"|"done"|"error"|"cancelled","id":"1",...}
 *   -> {"type":"cancel","id":"1"}
 */
export function attachLive(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/ws") return socket.destroy();
    if (!authorized(url.searchParams.get("token"), url.searchParams.get("key") ?? req.headers["x-api-key"])) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  wss.on("connection", (ws: WebSocket & { alive?: boolean }, req) => {
    ws.alive = true;
    ws.on("pong", () => { ws.alive = true; });
    const running = new Map<string, AbortController>();
    const send = (o: unknown) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 4_000_000) return ws.terminate(); // client cannot keep up: drop it, never pile up memory
      ws.send(JSON.stringify(o));
    };

    ws.on("message", (raw) => {
      let m: any;
      try { m = JSON.parse(raw.toString()); } catch { return send({ type: "error", error: "invalid json" }); }
      const id = String(m.id ?? randomUUID());
      if (m.type === "cancel") { running.get(id)?.abort(); running.delete(id); return send({ type: "cancelled", id }); }
      if (m.type !== "search") return send({ type: "error", id, error: "unknown message type" });

      const params = parseLiveParams(m);
      if (typeof params === "string") return send({ type: "error", id, error: params });
      if (!rateOk(clientOf(req))) return send({ type: "error", id, error: "rate limit: too many searches" });
      if (running.size >= 3 && !running.has(id)) return send({ type: "error", id, error: "too many concurrent searches" });

      running.get(id)?.abort();
      const ctl = new AbortController();
      running.set(id, ctl);
      liveSearch(params, (e) => send({ id, ...e }), ctl.signal)
        .catch((e) => send({ type: "error", id, error: String(e?.message ?? e) }))
        .finally(() => { if (running.get(id) === ctl) running.delete(id); });
    });
    ws.on("close", () => { for (const c of running.values()) c.abort(); running.clear(); });
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients as Set<WebSocket & { alive?: boolean }>) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  }, 30_000);
  beat.unref();
  return wss;
}
