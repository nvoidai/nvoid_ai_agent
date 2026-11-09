/** At most two short sentences (<= 240 chars). The full details stay on the source page. */
export function twoLine(description: string | undefined, fallback: string): string {
  const t = (description ?? "").replace(/\s+/g, " ").trim();
  if (!t) return fallback;
  let out = "";
  for (const s of t.split(/(?<=[.!?])\s+/).slice(0, 2)) {
    const next = out ? `${out} ${s}` : s;
    if (next.length > 240) break;
    out = next;
  }
  if (!out) out = t.length > 240 ? t.slice(0, 237).trimEnd() + "..." : t;
  return out;
}
