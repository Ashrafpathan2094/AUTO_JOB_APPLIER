import { readFileSync } from 'node:fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';

const defaultAnswerSchema = z.object({
  match: z.string().min(1).refine(
    (pattern) => {
      try {
        new RegExp(pattern, 'i');
        return true;
      } catch {
        return false;
      }
    },
    { message: 'must be a valid regular expression' },
  ),
  answer: z.string().min(1),
});

export const profileSchema = z.object({
  personal: z.object({
    fullName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().min(1),
    currentLocation: z.string().min(1),
    preferredLocations: z.array(z.string()).default([]),
    willingToRelocate: z.boolean().default(false),
  }),
  experience: z.object({
    totalYears: z.number().min(0),
    currentTitle: z.string().optional(),
    currentCompany: z.string().optional(),
    currentCtcLpa: z.number().min(0).optional(),
    expectedCtcLpa: z.number().min(0).optional(),
    noticePeriodDays: z.number().int().min(0).optional(),
    servingNotice: z.boolean().default(false),
  }),
  skills: z.array(z.string()).default([]),
  education: z
    .array(z.object({ degree: z.string(), institute: z.string().optional(), year: z.number().int().optional() }))
    .default([]),
  summary: z.string().optional(),
  defaultAnswers: z.array(defaultAnswerSchema).default([]),
});

export type Profile = z.infer<typeof profileSchema>;

export class ProfileError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid profile:\n- ${problems.join('\n- ')}`);
    this.name = 'ProfileError';
  }
}

export function parseProfile(yamlText: string): Profile {
  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (err) {
    throw new ProfileError([`not valid YAML: ${err instanceof Error ? err.message : String(err)}`]);
  }
  const result = profileSchema.safeParse(data);
  if (!result.success) {
    throw new ProfileError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}

export function loadProfile(path: string): Profile {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ProfileError([`cannot read profile at ${path}. Copy profile/profile.example.yaml to that path and fill it in.`]);
  }
  return parseProfile(text);
}

export function renderProfileForPrompt(profile: Profile): string {
  const { email: _email, phone: _phone, ...personal } = profile.personal;
  return stringifyYaml({ ...profile, personal });
}
