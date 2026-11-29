import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { profileCoverage } from '../src/verticals/finance/components/mentorProfile.ts';

test('coverage counts only distinct loaded linked cases', () => {
  const profile = { cases: [{id: 'a'}, {id: 'b'}], quotes: [{}, {}], methods: [
    {exampleIds: ['a', 'a', 'missing'], testResult: {}}, {exampleIds: ['a', 'b']},
  ] };
  assert.deepEqual(profileCoverage(profile as never), {cases: 2, quotes: 2, methods: 2, linkedCases: 2, testedMethods: 1});
});
