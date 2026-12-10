// A project's public number is its position in the plan. Its stored cycle is the
// first 15-day block of its window and stays the key for marks and submissions.
type ProjectPlanEntry = {
  project: number;
  cycle: number;
  endCycle: number;
  name: string;
};

const aiProjectPlan: readonly ProjectPlanEntry[] = [
  { cycle: 1, endCycle: 1, name: 'Game Live' },
  { cycle: 2, endCycle: 2, name: 'Intro Video' },
  { cycle: 3, endCycle: 3, name: 'Music / Video Song' },
  { cycle: 4, endCycle: 5, name: 'Website Development' },
  { cycle: 6, endCycle: 7, name: 'Portfolio + SEO' },
  { cycle: 8, endCycle: 8, name: 'Auto Blog' },
  { cycle: 9, endCycle: 9, name: 'ChatGPT-style Tool' },
  { cycle: 10, endCycle: 10, name: 'Telegram Agent' },
  { cycle: 11, endCycle: 11, name: 'Automation' },
  { cycle: 12, endCycle: 12, name: 'Real Business' },
].map((entry, index) => ({ ...entry, project: index + 1 }));

const digitalMarketingProjectPlan: readonly ProjectPlanEntry[] = [
  { cycle: 1, endCycle: 1, name: 'My Digital Marketing Starter Plan & Competitor Check' },
  { cycle: 2, endCycle: 2, name: 'Know Your Customer & Their Journey' },
  { cycle: 3, endCycle: 3, name: 'Create With AI' },
  { cycle: 4, endCycle: 4, name: 'Data Meets Social' },
  { cycle: 5, endCycle: 5, name: 'Get Found & Build It Right' },
  { cycle: 6, endCycle: 6, name: 'Smooth Shopping Experience' },
  { cycle: 7, endCycle: 7, name: 'Going Global' },
  { cycle: 8, endCycle: 8, name: 'Ad Campaign in Action' },
  { cycle: 9, endCycle: 9, name: 'Reach Them Locally and Directly' },
  { cycle: 10, endCycle: 10, name: 'Final Learning Project: Complete Marketing Plan' },
  { cycle: 11, endCycle: 12, name: 'Real Business Project + Final Project Report' },
].map((entry, index) => ({ ...entry, project: index + 1 }));

// The old plan had a separate slot for days 166–180. Keep its records on cycle 12.
const previousDigitalMarketingProject = { project: 12, cycle: 12, endCycle: 12, name: 'previous plan' };

const standardProjectPlan: readonly ProjectPlanEntry[] = Array.from({ length: 12 }, (_, index) => ({
  project: index + 1,
  cycle: index + 1,
  endCycle: index + 1,
  name: '',
}));

export function projectPlanForModule(module: string | null | undefined, includePreviousProject = false): readonly ProjectPlanEntry[] {
  if (module === 'ai') return aiProjectPlan;
  if (module === 'dm') {
    return includePreviousProject ? [...digitalMarketingProjectPlan, previousDigitalMarketingProject] : digitalMarketingProjectPlan;
  }
  return standardProjectPlan;
}

export function projectLabel({ project, name }: ProjectPlanEntry): string {
  return `Project ${project}${name ? ` (${name})` : ''}`;
}

const CYCLE_DAYS = 15;
const DAY_MS = 86_400_000;

export function projectSchedule(module: string, joinedOn: string | null, leftOn: string | null = null, includePreviousProject = false) {
  if (!joinedOn) return [];
  const joined = Date.parse(`${joinedOn}T00:00:00Z`);
  if (!Number.isFinite(joined)) return [];

  return projectPlanForModule(module, includePreviousProject).map((entry) => ({
    ...entry,
    start: new Date(joined + (entry.cycle - 1) * CYCLE_DAYS * DAY_MS).toISOString().slice(0, 10),
    due: new Date(joined + (entry.endCycle * CYCLE_DAYS - 1) * DAY_MS).toISOString().slice(0, 10),
  })).filter((entry) => !leftOn || entry.due <= leftOn);
}
