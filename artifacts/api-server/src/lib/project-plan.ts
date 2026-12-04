// AI plan entries use the first stored cycle of each project window for submissions.
export const aiProjectPlan = [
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
];

export const standardProjectPlan = Array.from({ length: 12 }, (_, index) => ({
  cycle: index + 1,
  endCycle: index + 1,
  name: '',
}));
