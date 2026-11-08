import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

/** Short-lived token so browsers never see the engine API key. Your backend calls POST /live/token with the key. */
export function signToken(ttlSec = config.liveTokenTtlSec): string {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + ttlSec })).toString("base64url");
  return `${payload}.${createHmac("sha256", config.apiKey).update(payload).digest("base64url")}`;
}
export function verifyToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const good = createHmac("sha256", config.apiKey).update(payload).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(good);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try { return JSON.parse(Buffer.from(payload, "base64url").toString()).exp > Date.now() / 1000; } catch { return false; }
}
export const keyOk = (k: unknown) => typeof k === "string" && k === config.apiKey;
export const authorized = (token?: string | null, key?: unknown) => verifyToken(token) || keyOk(key);

// simple per-client limiter: N searches per minute
const hits = new Map<string, number[]>();
export function rateOk(client: string): boolean {
  const now = Date.now(), list = (hits.get(client) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= config.liveSearchesPerMinute) { hits.set(client, list); return false; }
  list.push(now); hits.set(client, list); return true;
}
