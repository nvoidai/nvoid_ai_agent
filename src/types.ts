export interface RawJob {
  title: string; company?: string; location?: string; url: string; applyUrl?: string;
  description?: string; salary?: string; postedAt?: string; remote?: boolean;
  salaryMin?: number; salaryMax?: number; currency?: string; employmentType?: string;
}
export interface SourceRef { id: string; name: string; type: string }
/** Index references kept inside the stored record so a job can always be removed from every index exactly. */
export interface IndexRefs { tok: string[]; loc: string[]; city: string[]; region: string[]; cc: string[]; skill: string[]; co: string; src: string; ts: number; ck?: string; dk: string }
export interface StoredJob {
  id: string; title: string; company: string | null;
  location: { raw: string; city: string | null; countryCode: string | null };
  remote: boolean; skills: string[]; summary: string; postedAt: string | null; employmentType: string | null;
  salary: { min: number | null; max: number | null; currency: string | null; raw: string | null } | null;
  source: SourceRef; url: string; applyUrl: string; firstSeen: string; _i: IndexRefs;
}
export type PublicJob = Omit<StoredJob, "_i"> & { match?: { title: "exact" | "related"; location: string } };
export type Emit = (jobs: RawJob[]) => Promise<void>;
