import { createApp } from "./app.js";
import { config } from "./config.js";
import { crawlDue } from "./crawl/crawler.js";
import { listCompanies, poolSize } from "./db.js";
import { loadRegistry } from "./registry.js";

createApp().listen(config.port, () => console.log(`nvoid-jobs-api on :${config.port}  (stateless: results are fetched live and cached in memory only)`));

// Optional: if data/boards.json exists, keep those company boards in RAM so searches can include them instantly.
const n = loadRegistry();
if (n > 0) {
  console.log(`company boards: ${n} listed, loading their jobs into memory in the background`);
  const refresh = async () => { try { const r = await crawlDue(); console.log(`boards refreshed: ${r.length} crawled, ${poolSize()} jobs in memory (${listCompanies().length} companies)`); } catch (e) { console.error("board refresh failed", e); } };
  setTimeout(refresh, 1000);
  setInterval(refresh, config.boardsRefreshMinutes * 60_000);
}
