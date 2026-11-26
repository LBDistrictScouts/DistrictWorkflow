import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSurvey } from '../src/evaluate.js';
import { validateSurvey } from '../src/validate.js';
import { compileFixture, fixture } from './helpers.js';

test('[G19] a second survey year validates, builds and runs with no code change', () => {
  const result = validateSurvey(fixture('survey-second-year.example.yaml'), fixture('survey.example.yaml'));
  assert.deepEqual(result.issues, []);
  assert.equal(result.compiled?.surveyId, 'example-2028');

  const survey = compileFixture('survey-second-year.example.yaml');
  const ids = evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': ['volunteer'] }, ['source:tracked']).visible.map(({ item }) => item.id);
  assert.deepEqual(ids, ['age-group', 'adult-roles', 'communication-2028', 'support', 'time', 'training', 'adult-help', 'adult-comments']);
  assert.notEqual(survey.fingerprint, compileFixture().fingerprint);
});
