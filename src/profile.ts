import { z } from "zod";

export const ProfileSchema = z.object({
  id: z.string().default("me"),
  name: z.string(),
  email: z.string().email(),
  phone: z.string().optional(),
  titles: z.array(z.string()).min(1),
  cities: z.array(z.string()).default([]),
  experienceYears: z.number().default(0),
  skills: z.array(z.string()).default([]),
  summary: z.string().default(""),
  resumePath: z.string().optional(),
  extra: z.record(z.string()).default({}), // {"notice period":"30 days","expected ctc":"9 LPA","linkedin":"https://..."}
  excludeCompanies: z.array(z.string()).default([]),
  openToRemote: z.boolean().default(true),
  autoApply: z.boolean().default(false),            // auto mode: apply on public + internal jobs
  emailRecommendations: z.boolean().default(true),  // morning recommendation mail
});
export type Profile = z.infer<typeof ProfileSchema>;
