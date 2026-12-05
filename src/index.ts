import { createApp } from "./app.js";
import { assertConfig, config } from "./config.js";
import { lastError, redis } from "./redis.js";
import { startWorker } from "./worker/worker.js";
import { assertPostgresReady, closePostgres } from "./postgres.js";

assertConfig();
if (config.jobsStorageMode === "postgres") await assertPostgresReady();
// fail fast with a readable reason instead of retrying silently forever
try { await redis.ping(); } catch (e) {
  const reason = lastError || (e as Error).message, where = config.redisUrl.replace(/\/\/[^@/]*@/, "//***@");
  const hint = /NOAUTH|WRONGPASS/.test(reason) ? "Redis needs a password: set REDIS_URL=redis://:PASSWORD@127.0.0.1:6379 in .env (URL-encode special characters such as @ # /), and make sure the process runs from this folder so it finds .env"
    : /ECONNREFUSED/.test(reason) ? "nothing is listening there: is Redis running?" : "check REDIS_URL";
  console.error(`Cannot use Redis at ${where}: ${reason}\n=> ${hint}`);
  process.exit(1);
}
const wantApi = config.role !== "worker", wantWorker = config.role !== "api";
let server: ReturnType<ReturnType<typeof createApp>["listen"]> | undefined;
let worker: ReturnType<typeof startWorker> | undefined;

if (wantApi) server = createApp().listen(config.port, config.host, () => console.log(`nvoid-jobs-agent API on :${config.port}  (role=${config.role}, ${config.apiKeys.length} api key(s))`));
if (wantWorker) worker = startWorker();

let closing = false;
async function shutdown(sig: string) {
  if (closing) return; closing = true;
  console.log(`${sig}: shutting down`);
  server?.close();
  await worker?.stop();
  await Promise.allSettled([redis.quit(), closePostgres()]);
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT")); process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => console.error("unhandled:", e));
