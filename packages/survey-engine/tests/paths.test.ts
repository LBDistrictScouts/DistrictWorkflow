import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSurvey, parseSurveyFile } from '../src/compile.js';
import { enumeratePaths } from '../src/paths.js';
import { surveyYaml } from './helpers.js';

test('[G17] a required multiple-choice question with no options on a path still continues that path', () => {
  const survey = compileSurvey(parseSurveyFile(surveyYaml(`  - id: b
    questions:
      - id: tracked-only
        type: multiple
        text: Tracked only
        options: [{ id: a, text: A, sets: [picked], showIf: { all: [source:tracked] } }]
      - { id: after, type: scale, text: After, min: 1, max: 3, minLabel: a, maxLabel: b }
`)));

  const { paths, overflow } = enumeratePaths(survey);
  assert.equal(overflow, false);
  assert.deepEqual(paths, [
    { tags: ['source:open'], questions: ['tracked-only', 'after'] },
    { tags: ['picked', 'source:tracked'], questions: ['tracked-only', 'after'] },
  ]);
});

test('optional questions and plain options add a branch with no new tags', () => {
  const survey = compileSurvey(parseSurveyFile(surveyYaml(`  - id: b
    questions:
      - { id: one, type: single, text: One, required: false, options: [{ id: a, text: A, sets: [x] }] }
      - { id: many, type: multiple, text: Many, options: [{ id: a, text: A, sets: [y] }, { id: b, text: B }] }
`)));

  const open = enumeratePaths(survey).paths.filter((path) => path.tags.includes('source:open')).map((path) => path.tags.join(','));
  assert.deepEqual(open.sort(), ['source:open', 'source:open,x', 'source:open,x,y', 'source:open,y']);
});

function pathsOf(blocks: string, header = '') {
  return enumeratePaths(compileSurvey(parseSurveyFile(surveyYaml(blocks, header))));
}

test('a required single-choice question whose options all set tags has no untagged branch, and panels are not questions', () => {
  const { paths } = pathsOf(`  - id: b
    questions:
      - { id: note, type: panel, text: Note }
      - { id: one, type: single, text: One, options: [{ id: a, text: A, sets: [x] }, { id: b, text: B, sets: [y] }] }
`);

  assert.deepEqual(paths.map((path) => path.tags.join(',')).sort(), ['source:open,x', 'source:open,y', 'source:tracked,x', 'source:tracked,y']);
  assert.ok(paths.every((path) => path.questions.join(',') === 'one'));
});

test('paths reaching the same tags in a different order are one path', () => {
  const { paths } = pathsOf(`  - id: b
    questions:
      - { id: first, type: single, text: F, options: [{ id: a, text: A, sets: [x] }, { id: b, text: B, sets: [y] }] }
      - { id: second, type: single, text: S, options: [{ id: a, text: A, sets: [y] }, { id: b, text: B, sets: [x] }] }
`);

  assert.equal(paths.filter((path) => path.tags.includes('source:open')).length, 3);
});

test('the path limit is inclusive, and overflow returns no paths', () => {
  const survey = `  - id: b
    questions:
      - { id: one, type: single, text: One, options: [{ id: a, text: A, sets: [x] }, { id: b, text: B, sets: [y] }] }
`;

  assert.equal(pathsOf(survey, '  limits: { maxPaths: 4 }\n').overflow, false);
  assert.deepEqual(pathsOf(survey, '  limits: { maxPaths: 3 }\n'), { paths: [], reached: new Set(['one']), overflow: true });
});

test('wide multiple-choice questions overflow only when many options set tags', () => {
  const plain = Array.from({ length: 13 }, (_, index) => `{ id: p${index}, text: P }`).join(', ');
  assert.equal(pathsOf(`  - id: b\n    questions:\n      - { id: wide, type: multiple, text: W, options: [${plain}] }\n`).overflow, false);

  const sameTag = Array.from({ length: 12 }, (_, index) => `{ id: s${index}, text: S, sets: [w] }`).join(', ');
  assert.equal(pathsOf(`  - id: b\n    questions:\n      - { id: wide, type: multiple, text: W, options: [${sameTag}] }\n`).overflow, false);

  const tagged = Array.from({ length: 13 }, (_, index) => `{ id: t${index}, text: T, sets: [w] }`).join(', ');
  assert.deepEqual(pathsOf(`  - id: b\n    questions:\n      - { id: wide, type: multiple, text: W, options: [${tagged}] }\n`, '  limits: { maxPaths: 4096 }\n').paths, []);
});
