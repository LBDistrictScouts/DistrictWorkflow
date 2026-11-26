import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileSurvey, parseSurveyFile, SurveyFileError } from '../src/compile.js';
import { compiledSurveySchema } from '../src/schema.js';
import { compileFixture, fixture } from './helpers.js';
import { schemaFiles } from './schema-files.js';

test('compiling fills defaults and matches the compiled survey schema', () => {
  const survey = compileFixture();
  assert.deepEqual(compiledSurveySchema.parse(survey), survey);
  assert.deepEqual(survey.limits, { maxPaths: 512, maxQuestionsPerPath: 60, maxTextLength: 1000 });
  assert.deepEqual(survey.reporting.breakdowns, ['age-group', 'section', 'adult-roles']);

  const items = survey.blocks.flatMap((block) => block.items);
  const text = items.find((item) => item.id === 'adult-comments');
  assert.deepEqual(text, { id: 'adult-comments', type: 'text', text: 'Is there anything else you want to tell us?', required: false, showInResults: false, comment: true, maxLength: 1000, showIf: { all: ['adult'] } });
  assert.equal(items.find((item) => item.id === 'enjoy' && item.type === 'scale' && item.showInResults && item.required)?.id, 'enjoy');
  assert.equal(items.find((item) => item.id === 'time' && item.type === 'single' && item.showInResults && item.required)?.id, 'time');
  assert.equal(items.find((item) => item.id === 'young-comments' && item.type === 'text' && item.maxLength === 500)?.id, 'young-comments');
  assert.deepEqual(items.find((item) => item.id === 'young-help'), { id: 'young-help', type: 'panel', kind: 'help', text: 'Comments are not read straight away. If you need help now, talk to a leader or a trusted adult.', showIf: { any: ['scouts', 'explorers'] } });
});

test('the fingerprint ignores wording but not routing', () => {
  const source = fixture('survey.example.yaml');
  const base = compileFixture().fingerprint;
  assert.match(base, /^sha256:[0-9a-f]{64}$/);

  const reworded = compileSurvey(parseSurveyFile(source.replace('How supported do you feel in your role?', 'How well supported are you?').replace('Example district survey 2027', 'Renamed')));
  assert.equal(reworded.fingerprint, base);

  const rerouted = compileSurvey(parseSurveyFile(source.replace('showIf: { all: [network] }', 'showIf: { any: [network, volunteer] }')));
  assert.notEqual(rerouted.fingerprint, base);

  const option = compileSurvey(parseSurveyFile(source.replace('{ id: rarely, text: Rarely }', '{ id: never, text: Rarely }')));
  assert.notEqual(option.fingerprint, base);

  const range = compileSurvey(parseSurveyFile(source.replace('maxLength: 500', 'maxLength: 400')));
  assert.notEqual(range.fingerprint, base);

  for (const [from, to] of [
    ["showIf: { all: [adult] }\n        text: Comments are not read straight away. If you need help now, contact the district team.", "showIf: { all: [parent] }\n        text: Comments are not read straight away. If you need help now, contact the district team."],
    ['min: 1\n        max: 5\n        minLabel: Poorly', 'min: 0\n        max: 5\n        minLabel: Poorly'],
    ["{ id: young-person, text: I'm in a Scout section, sets: [young-person], showIf: { none: [source:tracked] } }", "{ id: young-person, text: I'm in a Scout section, sets: [young-person] }"],
    ['{ id: adult, text: I\'m an adult, sets: [adult], preselectIf: { all: [source:tracked] } }', '{ id: adult, text: I\'m an adult, sets: [adult] }'],
  ]) {
    assert.ok(source.includes(from), from);
    assert.notEqual(compileSurvey(parseSurveyFile(source.replace(from, to))).fingerprint, base, to);
  }

  const breakdowns = compileSurvey(parseSurveyFile(source.replace('breakdowns: [age-group, section, adult-roles]', 'breakdowns: [age-group]')));
  assert.notEqual(breakdowns.fingerprint, base);
});

test('empty conditions are dropped and text limits respect the survey limit', () => {
  const survey = compileSurvey(parseSurveyFile(`survey: { id: small, title: Small, limits: { maxTextLength: 200 } }
blocks:
  - id: b
    questions:
      - { id: t, type: text, text: T, maxLength: 900, showIf: { all: [], any: [], none: [] } }
      - { id: s, type: single, text: S, required: false, showInResults: false, options: [{ id: a, text: A, showIf: {} }] }
`));

  assert.deepEqual(survey.blocks[0]!.items, [
    { id: 't', type: 'text', text: 'T', required: false, showInResults: false, comment: false, maxLength: 200 },
    { id: 's', type: 'single', text: 'S', required: false, showInResults: false, options: [{ id: 'a', text: 'A', sets: [] }] },
  ]);
});

function failure(source: string): SurveyFileError {
  try {
    parseSurveyFile(source);
  } catch (error) {
    if (error instanceof SurveyFileError) return error;
    throw error;
  }

  throw new Error('Expected the survey file to be rejected');
}

test('invalid survey files raise a SurveyFileError with field paths', () => {
  const error = failure('survey: { id: x, title: X }\nblocks:\n  - id: b\n    questions:\n      - { id: s, type: scale, text: S, min: 5, max: 1, minLabel: a, maxLabel: b }\n');
  assert.ok(error.issues.some((issue) => issue.path.endsWith('max')));
  assert.match(error.message, /Survey file is invalid/);
  assert.equal(failure(': : :').issues[0]!.path, '');
  assert.match(failure('null').message, /\(file\)/);
  assert.equal(failure(': : :').issues[0]!.message.length > 0, true);
  assert.ok(failure('survey: { id: ok, title: "  " }\nblocks: [{ id: b, questions: [{ id: p, type: panel, text: P }] }]').issues.some((issue) => issue.path === 'survey.title'));
  assert.ok(failure('survey: { id: x, title: X }\nblocks:\n  - id: b\n    questions:\n      - { id: s, type: scale, text: S, min: 3, max: 3, minLabel: a, maxLabel: b }\n').issues.some((issue) => issue.path.endsWith('max')));
  assert.throws(() => failure('survey: { id: ok, title: Ok }\nblocks: [{ id: b, questions: [{ id: p, type: panel, text: P }] }]'), /Expected the survey file to be rejected/);
});

test('the checked-in JSON Schemas match the zod definitions', () => {
  for (const [path, schema] of Object.entries(schemaFiles())) {
    const checkedIn = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
    assert.deepEqual(checkedIn, schema, `${path} is out of date. Run yarn schemas`);
  }
});
