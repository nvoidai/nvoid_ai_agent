/**
 * City intelligence. "Delhi" must find Delhi, New Delhi, South Delhi... and rank Gurgaon/Noida (same NCR region) as nearby.
 */
interface City { id: string; region: string; aliases: string[] }

const CITIES: City[] = [
  { id: "delhi", region: "ncr", aliases: ["delhi", "new delhi", "south delhi", "north delhi", "east delhi", "west delhi", "central delhi", "connaught place", "nehru place", "okhla", "saket", "dwarka", "rohini", "janakpuri", "karol bagh", "pitampura", "vasant kunj", "mayur vihar", "laxmi nagar", "shahdara", "najafgarh"] },
  { id: "gurgaon", region: "ncr", aliases: ["gurgaon", "gurugram", "cyber city", "udyog vihar", "golf course road", "sohna road"] },
  { id: "noida", region: "ncr", aliases: ["noida", "greater noida", "noida extension", "sector 62", "sector 63"] },
  { id: "ghaziabad", region: "ncr", aliases: ["ghaziabad", "indirapuram", "vaishali"] },
  { id: "faridabad", region: "ncr", aliases: ["faridabad"] },
  { id: "bengaluru", region: "blr", aliases: ["bengaluru", "bangalore", "bengalooru", "whitefield", "electronic city", "koramangala", "hsr layout", "indiranagar", "marathahalli", "manyata", "bellandur", "sarjapur"] },
  { id: "mumbai", region: "mmr", aliases: ["mumbai", "bombay", "andheri", "powai", "bandra", "lower parel", "bkc", "malad", "goregaon", "worli", "kurla", "vikhroli"] },
  { id: "navi mumbai", region: "mmr", aliases: ["navi mumbai", "vashi", "belapur", "airoli", "kharghar"] },
  { id: "thane", region: "mmr", aliases: ["thane"] },
  { id: "hyderabad", region: "hyd", aliases: ["hyderabad", "secunderabad", "hitech city", "hi tech city", "gachibowli", "madhapur", "kondapur"] },
  { id: "pune", region: "pune", aliases: ["pune", "pimpri chinchwad", "pimpri", "hinjewadi", "kharadi", "hadapsar", "baner", "wakad", "magarpatta"] },
  { id: "chennai", region: "chn", aliases: ["chennai", "madras", "omr", "guindy", "sholinganallur", "tidel park", "siruseri"] },
  { id: "kolkata", region: "kol", aliases: ["kolkata", "calcutta", "salt lake", "howrah"] },
  { id: "ahmedabad", region: "gj", aliases: ["ahmedabad", "gift city"] },
  { id: "gandhinagar", region: "gj", aliases: ["gandhinagar"] },
  { id: "vadodara", region: "gj", aliases: ["vadodara", "baroda"] },
  { id: "surat", region: "surat", aliases: ["surat"] },
  { id: "jaipur", region: "jaipur", aliases: ["jaipur"] },
  { id: "lucknow", region: "lucknow", aliases: ["lucknow"] },
  { id: "indore", region: "indore", aliases: ["indore"] },
  { id: "bhopal", region: "bhopal", aliases: ["bhopal"] },
  { id: "nagpur", region: "nagpur", aliases: ["nagpur"] },
  { id: "nashik", region: "nashik", aliases: ["nashik"] },
  { id: "kochi", region: "kerala", aliases: ["kochi", "cochin", "ernakulam", "kakkanad", "infopark"] },
  { id: "thiruvananthapuram", region: "kerala", aliases: ["thiruvananthapuram", "trivandrum", "technopark"] },
  { id: "coimbatore", region: "coimbatore", aliases: ["coimbatore"] },
  { id: "madurai", region: "madurai", aliases: ["madurai"] },
  { id: "mysuru", region: "mysuru", aliases: ["mysuru", "mysore"] },
  { id: "mangaluru", region: "mangaluru", aliases: ["mangaluru", "mangalore"] },
  { id: "visakhapatnam", region: "vizag", aliases: ["visakhapatnam", "vizag"] },
  { id: "vijayawada", region: "vijayawada", aliases: ["vijayawada"] },
  { id: "bhubaneswar", region: "bhubaneswar", aliases: ["bhubaneswar"] },
  { id: "patna", region: "patna", aliases: ["patna"] },
  { id: "ranchi", region: "ranchi", aliases: ["ranchi"] },
  { id: "raipur", region: "raipur", aliases: ["raipur"] },
  { id: "guwahati", region: "guwahati", aliases: ["guwahati"] },
  { id: "dehradun", region: "dehradun", aliases: ["dehradun"] },
  { id: "chandigarh", region: "tricity", aliases: ["chandigarh"] },
  { id: "mohali", region: "tricity", aliases: ["mohali", "sas nagar"] },
  { id: "panchkula", region: "tricity", aliases: ["panchkula", "zirakpur"] },
  { id: "ludhiana", region: "ludhiana", aliases: ["ludhiana"] },
  { id: "amritsar", region: "amritsar", aliases: ["amritsar"] },
  { id: "kanpur", region: "kanpur", aliases: ["kanpur"] },
  { id: "agra", region: "agra", aliases: ["agra"] },
  { id: "jodhpur", region: "jodhpur", aliases: ["jodhpur"] },
  { id: "udaipur", region: "udaipur", aliases: ["udaipur"] },
];
const REGION_ALIASES: Record<string, string[]> = {
  ncr: ["ncr", "delhi ncr", "delhi-ncr", "national capital region", "delhi/ncr", "ncr region"],
  mmr: ["mmr", "mumbai metropolitan region", "mumbai region"],
};

const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
const REMOTE = /\b(remote|work from home|wfh|anywhere|worldwide|work from anywhere|distributed)\b/i;
const INDIA = /\b(india|pan india|across india)\b/i;

export function isRemoteText(...parts: (string | undefined)[]): boolean {
  return parts.some((p) => !!p && REMOTE.test(p));
}

/** City ids mentioned in a piece of text. "Delhi NCR" expands to every NCR city. */
export function cityKeys(text: string | undefined): string[] {
  if (!text) return [];
  const t = norm(text);
  const keys = new Set<string>();
  for (const c of CITIES) if (c.aliases.some((a) => t.includes(norm(a)))) keys.add(c.id);
  for (const [region, aliases] of Object.entries(REGION_ALIASES))
    if (aliases.some((a) => t.includes(norm(a)))) CITIES.filter((c) => c.region === region).forEach((c) => keys.add(c.id));
  return [...keys];
}

const regionOf = (id: string) => CITIES.find((c) => c.id === id)?.region;

export type GeoLevel = "exact" | "nearby" | "remote" | "country" | "unknown" | "none";
export interface GeoMatch { level: GeoLevel; score: number }

export function matchCity(jobLocation: string | undefined, jobRemote: boolean, wanted: string | undefined, includeRemote = true): GeoMatch {
  if (!wanted || !wanted.trim()) return { level: "exact", score: 1 };
  const wantedKeys = cityKeys(wanted);
  const jobKeys = cityKeys(jobLocation);

  if (wantedKeys.length === 0) {
    const w = norm(wanted); // unknown city: plain text match
    if (jobLocation && norm(jobLocation).includes(w)) return { level: "exact", score: 1 };
  } else {
    if (jobKeys.some((k) => wantedKeys.includes(k))) return { level: "exact", score: 1 };
    const wantedRegions = new Set(wantedKeys.map(regionOf));
    if (jobKeys.some((k) => wantedRegions.has(regionOf(k)))) return { level: "nearby", score: 0.75 };
  }
  if (includeRemote && (jobRemote || isRemoteText(jobLocation))) return { level: "remote", score: 0.5 };
  if (!jobLocation || !jobLocation.trim()) return { level: "unknown", score: 0.2 };
  if (jobKeys.length === 0 && INDIA.test(jobLocation) && wantedKeys.length > 0) return { level: "country", score: 0.3 };
  return { level: "none", score: 0 };
}
