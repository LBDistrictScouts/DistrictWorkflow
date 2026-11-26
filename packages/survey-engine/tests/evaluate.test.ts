import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultAnswers, evaluateSurvey, matchesCondition, visibleOptions, withoutStaleAnswers } from '../src/evaluate.js';
import { compileFixture } from './helpers.js';
import { isQuestion } from '../src/types.js';

const survey = compileFixture();
const open = ['source:open'];
const tracked = ['source:tracked'];

function visibleIds(answers: Parameters<typeof evaluateSurvey>[1], tags = open): string[] {
  return evaluateSurvey(survey, answers, tags).visible.map(({ item }) => item.id);
}

test('[G1] conditions use all, any and none lists of tags', () => {
  const tags = new Set(['adult', 'parent']);
  assert.equal(matchesCondition(undefined, tags), true);
  assert.equal(matchesCondition({ all: ['adult', 'parent'] }, tags), true);
  assert.equal(matchesCondition({ all: ['adult', 'volunteer'] }, tags), false);
  assert.equal(matchesCondition({ any: ['volunteer', 'parent'] }, tags), true);
  assert.equal(matchesCondition({ any: ['volunteer'] }, tags), false);
  assert.equal(matchesCondition({ any: [] }, tags), true);
  assert.equal(matchesCondition({ none: ['young-person'] }, tags), true);
  assert.equal(matchesCondition({ none: ['parent'] }, tags), false);
  assert.equal(matchesCondition({ none: ['volunteer', 'parent'] }, tags), false);
});

test('[G1] the first question separates young people from adults', () => {
  assert.deepEqual(visibleIds({}), ['age-group']);
  assert.deepEqual(visibleIds({ 'age-group': 'young-person' }), ['age-group', 'section', 'enjoy']);
  assert.deepEqual(visibleIds({ 'age-group': 'adult' }), ['age-group', 'adult-roles', 'adult-help', 'adult-comments']);
});

test('[G1] [G14] Beavers and Cubs see no free text, Scouts and Explorers see the help panel with comments', () => {
  const cubs = visibleIds({ 'age-group': 'young-person', section: 'cubs' });
  assert.deepEqual(cubs, ['age-group', 'section', 'enjoy', 'favourite']);

  const explorers = visibleIds({ 'age-group': 'young-person', section: 'explorers' });
  assert.deepEqual(explorers, ['age-group', 'section', 'enjoy', 'say', 'young-help', 'young-comments']);
});

test('[G1] a question shared by several roles is asked once', () => {
  const ids = visibleIds({ 'age-group': 'adult', 'adult-roles': ['parent', 'volunteer'] });
  assert.equal(ids.filter((id) => id === 'communication').length, 1);
  assert.deepEqual(ids, ['age-group', 'adult-roles', 'child-sections', 'communication', 'value', 'support', 'time', 'adult-help', 'adult-comments']);
});

test('[G1] role combinations add each role\'s questions', () => {
  const ids = visibleIds({ 'age-group': 'adult', 'adult-roles': ['volunteer', 'network'] });
  assert.deepEqual(ids, ['age-group', 'adult-roles', 'communication', 'support', 'time', 'network-activities', 'adult-help', 'adult-comments']);
  assert.deepEqual(evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': ['volunteer', 'network'] }, open).tags, ['adult', 'network', 'source:open', 'volunteer']);
});

test('[G2] a response cannot combine a young-person path with an adult role', () => {
  const result = evaluateSurvey(survey, { 'age-group': 'young-person', section: 'scouts', 'adult-roles': ['volunteer'], support: 4 }, open);
  assert.deepEqual(result.staleAnswers.sort(), ['adult-roles', 'support']);
  assert.ok(!result.tags.includes('volunteer'));
});

test('[G2] a tracked link hides the young-person option and preselects the Volunteer role', () => {
  const ageGroup = survey.blocks[0]!.items[0]!;
  assert.ok(isQuestion(ageGroup));
  assert.deepEqual(visibleOptions(ageGroup, new Set(tracked)).map((option) => option.id), ['adult']);
  assert.deepEqual(visibleOptions(ageGroup, new Set(open)).map((option) => option.id), ['young-person', 'adult']);

  assert.deepEqual(defaultAnswers(survey, {}, tracked), { 'age-group': 'adult', 'adult-roles': ['volunteer'] });
  assert.deepEqual(defaultAnswers(survey, {}, open), {});
  assert.deepEqual(defaultAnswers(survey, { 'age-group': 'adult', 'adult-roles': ['parent'] }, tracked), { 'age-group': 'adult', 'adult-roles': ['parent'] });

  const forged = evaluateSurvey(survey, { 'age-group': 'young-person' }, tracked);
  assert.deepEqual(forged.errors, [{ questionId: 'age-group', code: 'invalid_option' }]);
});

test('changed answers make later answers stale, and they can be removed', () => {
  const answers = { 'age-group': 'adult', 'adult-roles': ['parent'], 'child-sections': ['cubs'], value: 'yes', communication: 3 };
  assert.deepEqual(evaluateSurvey(survey, answers, open).staleAnswers, []);

  const changed = { ...answers, 'adult-roles': ['network'] };
  assert.deepEqual(evaluateSurvey(survey, changed, open).staleAnswers, ['child-sections', 'value', 'communication']);
  assert.deepEqual(withoutStaleAnswers(survey, changed, open), { 'age-group': 'adult', 'adult-roles': ['network'] });
});

test('required questions, invalid options, scale ranges, text limits and unknown questions are reported', () => {
  const result = evaluateSurvey(survey, {
    'age-group': 'adult',
    'adult-roles': ['volunteer', 'volunteer'],
    mystery: 'x',
  }, open);

  assert.deepEqual(result.errors, [{ questionId: 'adult-roles', code: 'invalid_option' }, { questionId: 'mystery', code: 'unknown_question' }]);

  const adult = { 'age-group': 'adult', 'adult-roles': ['volunteer'] };
  const errorsFor = (answers: Record<string, string | string[] | number>) => evaluateSurvey(survey, { ...adult, ...answers }, open).errors;

  assert.deepEqual(errorsFor({}), [{ questionId: 'communication', code: 'required' }, { questionId: 'support', code: 'required' }, { questionId: 'time', code: 'required' }]);
  assert.deepEqual(errorsFor({ communication: 6, support: 2.5, time: ['under-2'] }).map((error) => error.code), ['invalid_value', 'invalid_value', 'invalid_option']);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: 'never' }), [{ questionId: 'time', code: 'invalid_option' }]);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: 'over-5', 'adult-comments': 'x'.repeat(1001) }), [{ questionId: 'adult-comments', code: 'too_long' }]);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: 'over-5', 'adult-comments': 42 }), [{ questionId: 'adult-comments', code: 'invalid_value' }]);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: 'over-5', 'adult-comments': '' }), []);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: 'over-5', 'adult-comments': 'x'.repeat(1000) }), []);
  assert.deepEqual(errorsFor({ communication: 0, support: 5, time: 'over-5' }), [{ questionId: 'communication', code: 'invalid_value' }]);
  assert.deepEqual(errorsFor({ communication: 1, support: 5, time: '' }), [{ questionId: 'time', code: 'required' }]);
  assert.deepEqual(evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': 'volunteer' }, open).errors[0], { questionId: 'adult-roles', code: 'invalid_option' });
  assert.deepEqual(evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': [] }, open).errors[0], { questionId: 'adult-roles', code: 'required' });
  assert.deepEqual(evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': ['volunteer', 'astronaut'] }, open).errors[0], { questionId: 'adult-roles', code: 'invalid_option' });
});

test('panels are shown with no options, and an answer keyed by a panel ID is stale', () => {
  const result = evaluateSurvey(survey, { 'age-group': 'adult', 'adult-roles': ['parent'], 'adult-help': 'x' }, open);
  assert.deepEqual(result.visible.find(({ item }) => item.id === 'adult-help'), { blockId: 'adults', item: survey.blocks[2]!.items.find((item) => item.id === 'adult-help'), options: [] });
  assert.deepEqual(result.staleAnswers, ['adult-help']);
});

test('a complete valid response has no errors and no stale answers', () => {
  const result = evaluateSurvey(survey, { 'age-group': 'young-person', section: 'scouts', enjoy: 5, say: 3, 'young-comments': 'More camps please' }, open);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.staleAnswers, []);
  assert.deepEqual(result.tags, ['scouts', 'source:open', 'young-person']);
});
