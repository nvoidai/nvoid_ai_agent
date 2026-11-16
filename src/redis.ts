import { Redis } from "ioredis";
import { config } from "./config.js";

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  retryStrategy: (n) => Math.min(n * 200, 3000),
});
export let lastError = "";
redis.on("error", (e) => { lastError = e.message; if ((e as any).code !== "ECONNREFUSED" && !/NOAUTH|WRONGPASS/.test(e.message)) console.error("redis:", e.message); });

/** Every key lives under one prefix, so the index can share a Redis server with other apps. */
export const k = (...parts: (string | number)[]) => [config.prefix, ...parts].join(":");

// Claim up to N due tasks atomically and lease them (visibility timeout): safe with several workers, and a crashed worker's tasks come back.
redis.defineCommand("claimDue", {
  numberOfKeys: 1,
  lua: `local out, want, prefixes = {}, tonumber(ARGV[3]), {}
for p in string.gmatch(ARGV[4], '([^,]+)') do table.insert(prefixes, p) end
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 5000)
for _, id in ipairs(ids) do
  local ok = #prefixes == 0
  for _, p in ipairs(prefixes) do if string.sub(id, 1, #p) == p then ok = true break end end
  if ok then redis.call('ZADD', KEYS[1], ARGV[2], id); table.insert(out, id); if #out >= want then break end end
end
return out`,
});
declare module "ioredis" { interface RedisCommander<Context> { claimDue(key: string, now: number, leaseUntil: number, count: number, prefixes: string): Promise<string[]> } }
export async function deleteByPrefix(prefix = config.prefix): Promise<number> {
  let n = 0, cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:*`, "COUNT", 1000);
    cursor = next;
    if (keys.length) { n += keys.length; await redis.unlink(...keys); }
  } while (cursor !== "0");
  return n;
}
