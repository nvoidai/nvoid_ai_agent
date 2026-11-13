import { config } from "../config.js";

const lastHit = new Map<string, number>();
const robotsCache = new Map<string, { disallow: string[]; allow: string[] } | null>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request at a time per host, spaced by HOST_DELAY_MS. Keeps us polite and unblocked. */
async function throttle(host: string, delayMs = config.hostDelayMs) {
  const now = Date.now();
  const at = Math.max(now, (lastHit.get(host) ?? 0) + delayMs);
  lastHit.set(host, at);
  if (at > now) await sleep(at - now);
}

async function rawGet(url: string, accept = "text/html,application/json,*/*", extra: Record<string, string> = {}): Promise<Response> {
  let err: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": config.userAgent, accept, ...extra }, redirect: "follow", signal: AbortSignal.timeout(config.requestTimeoutMs) });
      if (res.status === 429) { const wait = Math.min(30, Number(res.headers.get("retry-after")) || 5); if (attempt === 0) { await sleep(wait * 1000); continue; } }
      if (res.status >= 500 && attempt === 0) { await sleep(800); continue; }
      return res;
    } catch (e) { err = e; await sleep(800); }
  }
  throw err instanceof Error ? err : new Error(String(err));
}

async function robots(origin: string) {
  if (robotsCache.has(origin)) return robotsCache.get(origin)!;
  let parsed: { disallow: string[]; allow: string[] } | null = null;
  try {
    const res = await rawGet(origin + "/robots.txt", "text/plain");
    if (res.ok) {
      const disallow: string[] = [], allow: string[] = [];
      let applies = false;
      for (const line of (await res.text()).split(/\r?\n/)) {
        const [kRaw, ...rest] = line.split("#")[0].split(":");
        const k = kRaw.trim().toLowerCase(), v = rest.join(":").trim();
        if (k === "user-agent") applies = v === "*" || /nvoidbot/i.test(v);
        else if (applies && k === "disallow" && v) disallow.push(v);
        else if (applies && k === "allow" && v) allow.push(v);
      }
      parsed = { disallow, allow };
    }
  } catch { /* no robots.txt reachable: allowed */ }
  robotsCache.set(origin, parsed);
  return parsed;
}

export async function allowedByRobots(url: string): Promise<boolean> {
  if (!config.respectRobots) return true;
  const u = new URL(url);
  const r = await robots(u.origin);
  if (!r) return true;
  const p = u.pathname + u.search;
  const dis = Math.max(0, ...r.disallow.filter((d) => p.startsWith(d)).map((d) => d.length));
  const alw = Math.max(0, ...r.allow.filter((a) => p.startsWith(a)).map((a) => a.length));
  return dis === 0 || alw >= dis;
}

/** Fetch a page. Pages obey robots.txt; public JSON APIs are fetched with robots:false. */
export async function getText(url: string, opts: { robots?: boolean; delayMs?: number; headers?: Record<string, string> } = {}): Promise<string> {
  const robotsOn = opts.robots ?? true;
  if (robotsOn && !(await allowedByRobots(url))) throw new Error(`blocked by robots.txt: ${url}`);
  await throttle(new URL(url).host, opts.delayMs ?? (robotsOn ? config.hostDelayMs : config.apiDelayMs));
  const res = await rawGet(url, undefined, opts.headers);
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).host}`);
  return res.text();
}
export async function postJson<T = any>(url: string, body: unknown): Promise<T> {
  await throttle(new URL(url).host, config.apiDelayMs);
  const res = await fetch(url, { method: "POST", headers: { "user-agent": config.userAgent, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(config.requestTimeoutMs) });
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).host}`);
  return (await res.json()) as T;
}
export async function getJson<T = any>(url: string, headers?: Record<string, string>): Promise<T> {
  return JSON.parse(await getText(url, { robots: false, headers })) as T;
}
