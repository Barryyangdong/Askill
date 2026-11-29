import type { Profile } from '../lib/distillation';

// Counts describe the currently loaded teaching material, not all historical trades.
export function profileCoverage(profile: Profile) {
  const methods = profile.methods ?? [];
  const caseIds = new Set(profile.cases.map(c => c.id));
  return {
    cases: caseIds.size,
    quotes: profile.quotes.length,
    methods: methods.length,
    linkedCases: new Set(methods.flatMap(m => m.exampleIds).filter(id => caseIds.has(id))).size,
    testedMethods: methods.filter(m => m.testResult != null).length,
  };
}

export function caseObservation(profile: Profile, field: 'positionPct' | 'holdingCount') {
  const rows = profile.cases.filter(c => typeof c[field] === 'number' && Number.isFinite(c[field]));
  const values = rows.map(c => c[field] as number).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return { n: values.length, median: values.length ? (values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2) : null,
    dates: rows.map(c => c.date).sort() };
}
