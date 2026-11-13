import { Redis } from "ioredis";
import { config } from "./config.js";

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  retryStrategy: (n) => Math.min(n * 200, 3000),
});
redis.on("error", (e) => { if ((e as any).code !== "ECONNREFUSED") console.error("redis:", e.message); });

/** Every key lives under one prefix, so the index can share a Redis server with other apps. */
export const k = (...parts: (string | number)[]) => [config.prefix, ...parts].join(":");

// Claim up to N due tasks atomically and lease them (visibility timeout): safe with several workers, and a crashed worker's tasks come back.
redis.defineCommand("claimDue", {
  numberOfKeys: 1,
  lua: `local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[3])
for _, id in ipairs(ids) do redis.call('ZADD', KEYS[1], ARGV[2], id) end
return ids`,
});
declare module "ioredis" { interface RedisCommander<Context> { claimDue(key: string, now: number, leaseUntil: number, count: number): Promise<string[]> } }

export async function deleteByPrefix(prefix = config.prefix): Promise<number> {
  let n = 0, cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:*`, "COUNT", 1000);
    cursor = next;
    if (keys.length) { n += keys.length; await redis.unlink(...keys); }
  } while (cursor !== "0");
  return n;
}
