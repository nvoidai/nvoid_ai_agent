export interface RawJob {
  title: string; company?: string; location?: string; url: string; applyUrl?: string;
  description?: string; salary?: string; postedAt?: string; remote?: boolean;
  salaryMin?: number; salaryMax?: number; currency?: string; employmentType?: string;
  /** YEAR | MONTH | HOUR ... when the source says it; validThrough = last day the posting is open (JSON-LD). */
  salaryPeriod?: string; validThrough?: string;
}
export interface SourceRef { id: string; name: string; type: string }
/** Index references kept inside the stored record so a job can always be removed from every index exactly. */
export interface IndexRefs {
  tok: string[]; loc: string[]; city: string[]; region: string[]; cc: string[]; skill: string[]; co: string; src: string; ts: number; ck?: string; dk: string;
  st?: string;                                  // state key "CC:slug"
  jt?: string; wm?: string; lv?: string;        // job type, work mode, level
  sal?: { cur: string; min: number; max: number }; // annual pay range, for the salary filter
  ir?: string[];                                // countries a remote job can be done from
}
export interface Pay { min: number; max: number; currency: string; period: "year"; label: string }
export interface StoredJob {
  id: string; title: string; company: string | null;
  location: { raw: string; city: string | null; state: string | null; stateSlug: string | null; countryCode: string | null };
  remote: boolean; skills: string[]; summary: string; postedAt: string | null; employmentType: string | null;
  /** annual pay, in the currency of the posting */
  salary: Pay | null;
  /** normalised: full-time | part-time | contract | internship | freelance | temporary  /  remote | hybrid | onsite  /  fresher | junior | mid | senior | lead | manager */
  /** the longest notice period (days) the posting accepts; null = not stated */ noticePeriodDays?: number | null;
  workMode: string | null; level: string | null; experience: { min: number; max: number } | null; quality: number; validThrough: string | null;
  source: SourceRef; url: string; applyUrl: string; firstSeen: string; _i: IndexRefs;
}
export type PublicJob = Omit<StoredJob, "_i">;
export type Emit = (jobs: RawJob[]) => Promise<void>;
