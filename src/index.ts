import { createApp } from "./app.js";
import { assertConfig, config } from "./config.js";
import { closeDb, ensureSchema, lastError } from "./db.js";
import { startWorker } from "./worker/worker.js";

assertConfig();
// fail fast with a readable reason instead of retrying silently forever
try { await ensureSchema(); } catch (e) {
  const reason = lastError || (e as Error).message, where = config.databaseUrl.replace(/\/\/[^@/]*@/, "//***@");
  const hint = /password authentication|SASL|authentication/i.test(reason) ? "wrong user or password: check NVOID_JOBS_DATABASE_URL (URL-encode special characters in the password, e.g. @ -> %40)"
    : /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|timeout/i.test(reason) ? "cannot reach the server: check host, port, firewall and that PostgreSQL accepts connections from this machine"
    : /does not exist/i.test(reason) ? "the database named in NVOID_JOBS_DATABASE_URL does not exist" : /permission denied/i.test(reason) ? `the user needs permission to create the schema "${config.pgSchema}" (or ask a DBA to create it and grant ALL on it)` : /SSL|ssl/.test(reason) ? "try adding ?sslmode=require to NVOID_JOBS_DATABASE_URL (or remove it if the server has no SSL)" : "check NVOID_JOBS_DATABASE_URL";
  console.error(`Cannot use PostgreSQL at ${where}: ${reason}\n=> ${hint}`);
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
  await Promise.allSettled([closeDb()]);
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT")); process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => console.error("unhandled:", e));
