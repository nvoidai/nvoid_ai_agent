import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { listCompanies, upsertCompany } from "./db.js";

/** data/boards.json is a list of COMPANIES (name + job board), not jobs. Jobs are fetched into RAM only. */
export function loadRegistry(file = config.boardsFile): number {
  if (!existsSync(file)) return 0;
  const list = JSON.parse(readFileSync(file, "utf8")) as { name: string; atsType?: string; atsToken?: string; careersUrl?: string; locations?: string[] }[];
  for (const c of list) upsertCompany(c);
  return list.length;
}
export function saveRegistry(file = config.boardsFile): number {
  const rows = listCompanies().filter((c) => c.ats_type || c.careers_url).map((c) => ({ name: c.name, atsType: c.ats_type ?? undefined, atsToken: c.ats_token ?? undefined, careersUrl: c.careers_url ?? undefined, locations: c.locations?.split(",").filter(Boolean) }));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(rows, null, 1));
  return rows.length;
}
