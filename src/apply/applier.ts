import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Frame, type Page } from "playwright";
import { config } from "../config.js";
import type { Job } from "../db.js";
import type { Profile } from "../profile.js";

export interface ApplyResult { ok: boolean; status: "applied" | "queued" | "failed"; method: string; notes?: string }
export interface Applier { apply(profile: Profile, job: Job): Promise<ApplyResult> }

const coverNote = (p: Profile, j: Job) =>
  `Hello, I am ${p.name}, applying for the ${j.title} role at ${j.company}. I have ${p.experienceYears} years of experience${p.skills.length ? ` with ${p.skills.slice(0, 6).join(", ")}` : ""}. ${p.summary} I would welcome the chance to discuss how I can contribute. Thank you for your time.`;

/** Internal nvoidai.com jobs: hand over to your own backend. No browser needed. */
export class InternalApplier implements Applier {
  async apply(profile: Profile, job: Job): Promise<ApplyResult> {
    if (!config.internalApplyUrl) return { ok: true, status: "queued", method: "internal", notes: "INTERNAL_APPLY_URL not set; application not sent" };
    try {
      const res = await fetch(config.internalApplyUrl, {
        method: "POST",
        headers: { "content-type": "application/json", ...(config.internalApplyToken ? { authorization: `Bearer ${config.internalApplyToken}` } : {}) },
        body: JSON.stringify({ jobId: job.id, jobUrl: job.url, profile }),
        signal: AbortSignal.timeout(30_000),
      });
      return res.ok ? { ok: true, status: "applied", method: "internal" } : { ok: false, status: "failed", method: "internal", notes: `backend answered ${res.status}` };
    } catch (e) { return { ok: false, status: "failed", method: "internal", notes: (e as Error).message }; }
  }
}

export class DryRunApplier implements Applier {
  async apply(profile: Profile, job: Job): Promise<ApplyResult> {
    return { ok: true, status: "queued", method: "dry-run", notes: coverNote(profile, job) };
  }
}

// ---------------- real browser applier ----------------
type Ctx = Page | Frame;
export interface Field { idx: number; tag: string; type: string; name: string; label: string; required: boolean; options?: string[] }
type Step = { idx: number; action: "fill" | "select" | "check" | "upload_resume" | "skip"; value?: string };
const DECLINE = /decline|prefer not|do not wish|don'?t wish|not to (say|answer|disclose)/i;

async function extractFields(ctx: Ctx): Promise<Field[]> {
  return ctx.evaluate(() => {
    const out: any[] = [];
    const els = Array.from(document.querySelectorAll("input,textarea,select")) as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)[];
    els.forEach((el, i) => {
      const type = (el as HTMLInputElement).type ?? el.tagName.toLowerCase();
      if (["hidden", "submit", "button", "image", "reset"].includes(type)) return;
      const r = el.getBoundingClientRect();
      if (type !== "file" && (r.width === 0 || r.height === 0)) return;
      const id = el.id;
      const label = (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent) || el.closest("label")?.textContent ||
        el.getAttribute("aria-label") || (el as HTMLInputElement).placeholder || el.getAttribute("name") || "";
      el.setAttribute("data-nvoid", String(i));
      out.push({
        idx: i, tag: el.tagName.toLowerCase(), type, name: el.getAttribute("name") ?? "", label: label.replace(/\s+/g, " ").trim().slice(0, 200),
        required: (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true",
        options: el.tagName === "SELECT" ? Array.from((el as HTMLSelectElement).options).map((o) => o.text).slice(0, 40) : undefined
      });
    });
    return out;
  });
}
async function bestContext(page: Page): Promise<{ ctx: Ctx; fields: Field[] }> {
  let best: { ctx: Ctx; fields: Field[] } = { ctx: page, fields: await extractFields(page).catch(() => []) };
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    const fields = await extractFields(f).catch(() => []);
    if (fields.length > best.fields.length) best = { ctx: f, fields };
  }
  return best;
}

export function planFields(fields: Field[], p: Profile, note: string): { plan: Step[]; unknown: Field[] } {
  const plan: Step[] = [], unknown: Field[] = [];
  const [first, ...rest] = p.name.trim().split(/\s+/);
  let resumeDone = false;
  for (const f of fields) {
    const t = `${f.label} ${f.name}`.toLowerCase();
    const set = (action: Step["action"], value?: string) => plan.push({ idx: f.idx, action, value });
    const extraKey = Object.keys(p.extra).find((k) => t.includes(k.toLowerCase()));
    if (f.type === "file") { if (!resumeDone && !/cover/.test(t)) { resumeDone = true; set("upload_resume"); } else set("skip"); }
    else if (extraKey && f.type !== "checkbox") set(f.tag === "select" ? "select" : "fill", p.extra[extraKey]);
    else if (f.tag === "select" && /gender|race|ethnic|veteran|disabilit|hispanic|latino|sexual|pronoun|orientation/.test(t) && f.options?.some((o) => DECLINE.test(o)))
      set("select", f.options!.find((o) => DECLINE.test(o))!);
    else if (f.type === "email" || /e-?mail/.test(t)) set("fill", p.email);
    else if (f.type === "tel" || /phone|mobile|contact number/.test(t)) p.phone ? set("fill", p.phone) : unknown.push(f);
    else if (/first name|given name/.test(t)) set("fill", first);
    else if (/last name|surname|family name/.test(t)) set("fill", rest.join(" ") || first);
    else if (/full name|your name|^name\b|\bname$/.test(t)) set("fill", p.name);
    else if (f.type === "checkbox" && /agree|consent|terms|privacy|acknowledge|accept/.test(t)) set("check");
    else if (/years of experience|total experience|experience \(years\)/.test(t) && f.tag !== "select") set("fill", String(p.experienceYears));
    else if (/current (location|city)|\bcity\b|location/.test(t) && f.tag === "input" && p.cities[0]) set("fill", p.cities[0]);
    else if (f.tag === "textarea" && /cover|why|motivat|additional|message|tell us|about you/.test(t)) set("fill", note);
    else unknown.push(f);
  }
  return { plan, unknown };
}

async function blocker(page: Page): Promise<string | null> {
  if ((await page.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha, iframe[src*="turnstile"], .cf-turnstile').count()) > 0) return "captcha present";
  for (const f of page.frames()) if ((await f.locator('input[type="password"]').count().catch(() => 0)) > 0) return "login required";
  return null;
}
async function pageText(page: Page) {
  const parts: string[] = [];
  for (const f of page.frames()) parts.push(await f.locator("body").innerText().catch(() => ""));
  return parts.join("\n").slice(0, 4000);
}
const SUCCESS = /thank you for (applying|your application)|thanks for applying|application (has been )?(received|submitted|sent)|successfully (applied|submitted)|we('| ha)ve received your application/i;

export class BrowserApplier implements Applier {
  async apply(profile: Profile, job: Job): Promise<ApplyResult> {
    const browser = await chromium.launch({
      headless: config.headless, executablePath: process.env.CHROMIUM_PATH || undefined,
      args: (process.env.CHROMIUM_ARGS ?? "--no-sandbox").split(/\s+/).filter(Boolean),
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    try {
      await page.goto(job.applyUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(1500);
      let target = page;
      if ((await bestContext(page)).fields.length < 3) {
        const apply = page.locator('a:has-text("Apply"), button:has-text("Apply")').first();
        if (await apply.count()) {
          const popup = ctx.waitForEvent("page", { timeout: 4000 }).catch(() => null);
          await apply.click({ timeout: 5000 }).catch(() => { });
          const np = await popup;
          if (np) target = np;
          await target.waitForLoadState("domcontentloaded").catch(() => { });
          await target.waitForTimeout(1500);
        }
      }
      return await this.fill(target, profile, job);
    } catch (e) { return { ok: false, status: "failed", method: "browser", notes: `error: ${(e as Error).message}` }; }
    finally { await browser.close(); }
  }

  private async fill(page: Page, profile: Profile, job: Job): Promise<ApplyResult> {
    const fail = (notes: string): ApplyResult => ({ ok: false, status: "failed", method: "browser", notes });
    const b = await blocker(page);
    if (b) return fail(`needs manual: ${b}`);
    const { ctx, fields } = await bestContext(page);
    if (!fields.length) return fail("no application form found");

    const { plan, unknown } = planFields(fields, profile, coverNote(profile, job));
    void unknown;
    const answered = new Map(plan.filter((s) => s.action !== "skip").map((s) => [s.idx, s]));
    const missing = fields.filter((f) => f.required && !answered.has(f.idx));
    if (missing.length) return fail(`needs manual: unknown required fields -> ${missing.map((f) => f.label || f.name).join(", ")}`);
    if (plan.some((s) => s.action === "upload_resume") && !profile.resumePath) return fail("needs manual: resumePath not set in profile");

    for (const s of plan) {
      const el = ctx.locator(`[data-nvoid="${s.idx}"]`).first();
      if (!(await el.count())) continue;
      try {
        if (s.action === "fill" && s.value !== undefined) await el.fill(s.value, { timeout: 5000 });
        else if (s.action === "select" && s.value) await el.selectOption({ label: s.value }, { timeout: 5000 });
        else if (s.action === "check") await el.check({ timeout: 5000, force: true });
        else if (s.action === "upload_resume") await el.setInputFiles(profile.resumePath!, { timeout: 8000 });
      } catch (e) {
        const f = fields.find((x) => x.idx === s.idx);
        if (f?.required) return fail(`could not fill required field "${f.label}": ${(e as Error).message}`);
      }
    }
    const submit = ctx.locator('button[type="submit"], input[type="submit"], button:has-text("Submit"), button:has-text("Send application"), button:has-text("Apply")').last();
    if (!(await submit.count())) return fail("submit button not found");
    await submit.click({ timeout: 8000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => { });
    await page.waitForTimeout(2000);

    await mkdir(path.join(config.dataDir, "proofs"), { recursive: true });
    const shot = path.join(config.dataDir, "proofs", `${job.id}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => { });
    const text = await pageText(page);
    return SUCCESS.test(text)
      ? { ok: true, status: "applied", method: "browser", notes: `submitted; proof: ${shot}` }
      : fail(`clicked submit but no confirmation found; check proof: ${shot}`);
  }
}

export function applierFor(job: Job): Applier {
  if (job.source === "nvoidai") return new InternalApplier();
  return config.applier === "dry-run" ? new DryRunApplier() : new BrowserApplier();
}
