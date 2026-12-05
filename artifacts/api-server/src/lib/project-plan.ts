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

const standardProjectPlan: readonly ProjectPlanEntry[] = Array.from({ length: 12 }, (_, index) => ({
  project: index + 1,
  cycle: index + 1,
  endCycle: index + 1,
  name: '',
}));

export function projectPlanForModule(module: string | null | undefined): readonly ProjectPlanEntry[] {
  return module === 'ai' ? aiProjectPlan : standardProjectPlan;
}

export function projectLabel({ project, name }: ProjectPlanEntry): string {
  return `Project ${project}${name ? ` (${name})` : ''}`;
}

const CYCLE_DAYS = 15;
const DAY_MS = 86_400_000;

export function projectSchedule(module: string, joinedOn: string | null, leftOn: string | null = null) {
  if (!joinedOn) return [];
  const joined = Date.parse(`${joinedOn}T00:00:00Z`);
  if (!Number.isFinite(joined)) return [];

  return projectPlanForModule(module).map((entry) => ({
    ...entry,
    start: new Date(joined + (entry.cycle - 1) * CYCLE_DAYS * DAY_MS).toISOString().slice(0, 10),
    due: new Date(joined + (entry.endCycle * CYCLE_DAYS - 1) * DAY_MS).toISOString().slice(0, 10),
  })).filter((entry) => !leftOn || entry.due <= leftOn);
}
