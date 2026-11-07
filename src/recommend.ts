import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nodemailer from "nodemailer";
import { config } from "./config.js";
import { hasApplied, one, run, nowIso } from "./db.js";
import type { Profile } from "./profile.js";
import { searchJobs, type SearchHit } from "./search.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

/** Best matches for a profile, grouped by source, trimmed to the quotas, never repeating an earlier mail. */
export function buildRecommendations(profile: Profile) {
  const pool = new Map<string, SearchHit>();
  for (const title of profile.titles) for (const city of profile.cities.length ? profile.cities : [undefined]) {
    for (const j of searchJobs({ title, city, limit: 100, minScore: 45, experienceYears: profile.experienceYears, includeRemote: profile.openToRemote }).jobs)
      if (!pool.has(j.id) || pool.get(j.id)!.score < j.score) pool.set(j.id, j);
  }
  const fresh = [...pool.values()]
    .filter((j) => !hasApplied(j.id, profile.id) && !one("SELECT 1 x FROM recommended WHERE profile_id=? AND job_id=?", profile.id, j.id))
    .sort((a, b) => b.score - a.score);
  const buckets: Record<string, SearchHit[]> = {};
  for (const [source, quota] of Object.entries(config.recoQuotas)) buckets[source] = fresh.filter((j) => j.source === source).slice(0, quota);
  return buckets;
}

export function renderEmail(profile: Profile, buckets: Record<string, SearchHit[]>): string {
  const label: Record<string, string> = { nvoidai: "Jobs on nvoidai.com", public: "Company career pages" };
  const section = (k: string) => !buckets[k]?.length ? "" : `<h3>${label[k] ?? k} (${buckets[k].length})</h3><ul>${buckets[k].map((j) =>
    `<li><a href="${esc(j.url)}"><b>${esc(j.title)}</b></a> - ${esc(j.company)}${j.location ? ", " + esc(j.location) : ""} <small>(match ${Math.round(j.score)}%)</small></li>`).join("")}</ul>`;
  return `<div style="font-family:Arial,sans-serif;max-width:640px"><h2>Good morning ${esc(profile.name)}, your job picks</h2>
${Object.keys(buckets).map(section).join("") || "<p>No new matches today. We keep searching.</p>"}
<p style="color:#666;font-size:12px">NvoidBot can apply for you on nvoidai.com and public company career pages, and reports the status of those applications. Jobs on third-party platforms that need a login are not applied to by NvoidBot.</p></div>`;
}

export async function sendRecommendations(profile: Profile): Promise<{ sent: number; via: string; file?: string }> {
  const buckets = buildRecommendations(profile);
  const total = Object.values(buckets).reduce((n, a) => n + a.length, 0);
  if (!total) return { sent: 0, via: "none" };
  const html = renderEmail(profile, buckets);
  const subject = `${total} new job matches for ${profile.titles[0]}${profile.cities[0] ? " in " + profile.cities[0] : ""}`;
  let via = "smtp", file: string | undefined;
  if (config.smtp.host) {
    await nodemailer.createTransport({ host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined })
      .sendMail({ from: config.mailFrom, to: profile.email, subject, html });
  } else {
    via = "outbox";
    await mkdir(path.join(config.dataDir, "outbox"), { recursive: true });
    file = path.join(config.dataDir, "outbox", `${new Date().toISOString().slice(0, 10)}-${profile.id}.html`);
    await writeFile(file, `<!-- to: ${profile.email} | subject: ${subject} -->\n${html}`);
  }
  for (const a of Object.values(buckets)) for (const j of a) run("INSERT OR IGNORE INTO recommended VALUES(?,?,?)", profile.id, j.id, nowIso());
  return { sent: total, via, file };
}
