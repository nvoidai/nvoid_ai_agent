import { createApp } from "./app.js";
import { assertConfig, config } from "./config.js";
import { redis } from "./redis.js";
import { startWorker } from "./worker/worker.js";

assertConfig();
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
  await redis.quit().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", () => shutdown("SIGINT")); process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => console.error("unhandled:", e));
