export function slugs(name: string): string[] {
  const base = name.toLowerCase().replace(/\b(inc|ltd|pvt|llc|technologies|technology|labs|private|limited|india|software|systems)\b\.?/g, "").replace(/[^a-z0-9 ]/g, "").trim();
  return [...new Set([base.replace(/\s+/g, ""), base.replace(/\s+/g, "-"), name.toLowerCase().replace(/[^a-z0-9]/g, "")])].filter(Boolean);
}
