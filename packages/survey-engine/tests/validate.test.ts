import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio, validateSurvey as runValidation, validateTheme } from '../src/validate.js';
import { defaultTheme, surveySettingsSchema } from '../src/schema.js';
import { fixture, surveyYaml } from './helpers.js';

// Every issue must say what is wrong and how to fix it, naming the question when there is one.
function validateSurvey(...args: Parameters<typeof runValidation>): ReturnType<typeof runValidation> {
  const result = runValidation(...args);

  for (const issue of result.issues) {
    assert.ok(issue.message.length > 20, `${issue.rule} has no message`);
    assert.ok(issue.fix.length > 10, `${issue.rule} has no fix`);

    if (issue.questionId) assert.ok(issue.message.includes(`'${issue.questionId}'`), `${issue.rule} message does not name ${issue.questionId}`);
  }

  return result;
}

function rules(source: string, previous?: string): string[] {
  return validateSurvey(source, previous).issues.map((issue) => `${issue.rule}:${issue.questionId ?? ''}`);
}

const roles = `  - id: about
    questions:
      - id: role
        type: single
        text: Role?
        options:
          - { id: young, text: Young, sets: [young-person] }
          - { id: beaver, text: Beaver, sets: [young-person, beavers] }
          - { id: adult, text: Adult, sets: [adult] }
`;

test('[G17] the example survey is valid and lists every path with its questions', () => {
  const result = validateSurvey(fixture('survey.example.yaml'));
  assert.deepEqual(result.issues, []);
  assert.equal(result.ok, true);
  assert.ok(result.paths.length > 10);
  assert.ok(result.paths.every((path) => path.questions[0] === 'age-group'));
  assert.ok(result.paths.some((path) => path.tags.includes('cubs') && path.questions.includes('favourite')));
  assert.ok(result.paths.filter((path) => path.tags.includes('source:tracked')).every((path) => !path.tags.includes('young-person')));
});

test('[G17] a file that does not match the format names the field', () => {
  const result = validateSurvey('survey: { id: Bad ID }\nblocks: []');
  assert.equal(result.ok, false);
  assert.ok(result.issues.every((issue) => issue.rule === 'schema'));
  assert.ok(result.issues.some((issue) => issue.message.startsWith('survey.id:')));
  assert.equal(validateSurvey('blocks: [').issues[0]!.rule, 'schema');
  assert.match(validateSurvey('blocks: [').issues[0]!.message, /^The file:/);
});

test('[G17] a condition with an unknown tag fails with a fix', () => {
  const result = validateSurvey(surveyYaml(`${roles}      - { id: q, type: scale, text: Q, min: 1, max: 5, minLabel: a, maxLabel: b, showIf: { all: [volunter] } }\n`));
  const issue = result.issues.find((item) => item.rule === 'unknown-tag')!;
  assert.equal(issue.questionId, 'q');
  assert.match(issue.fix, /sets: \[volunter\]/);
});

test('[G17] a condition using a tag set only by a later question fails', () => {
  const source = surveyYaml(`  - id: b
    questions:
      - { id: early, type: scale, text: Early, min: 1, max: 5, minLabel: a, maxLabel: b, showIf: { any: [late-tag] } }
      - id: setter
        type: single
        text: Setter
        options: [{ id: x, text: X, sets: [late-tag] }, { id: y, text: Y, showIf: { none: [late-tag] } }]
`);

  assert.deepEqual(rules(source), ['later-tag:early', 'later-tag:setter', 'unreachable:early']);
});

test('[G17] an impossible condition makes its question unreachable', () => {
  const source = surveyYaml(`${roles}      - { id: both, type: scale, text: Both, min: 1, max: 5, minLabel: a, maxLabel: b, showIf: { all: [young-person, adult] } }\n`);
  assert.deepEqual(rules(source), ['unreachable:both']);

  const panel = surveyYaml(`${roles}      - { id: note, type: panel, text: Note, showIf: { all: [adult], none: [adult] } }\n`);
  assert.deepEqual(rules(panel), ['unreachable:note']);
});

test('[G17] path count and path length limits are enforced', () => {
  const many = Array.from({ length: 10 }, (_, index) => `      - id: m${index}
        type: single
        text: M${index}
        options: [{ id: a, text: A, sets: [t${index}a] }, { id: b, text: B, sets: [t${index}b] }]
`).join('');

  assert.deepEqual(rules(surveyYaml(`  - id: b\n    questions:\n${many}`)), ['path-limit:']);

  const long = Array.from({ length: 4 }, (_, index) => `      - { id: s${index}, type: scale, text: S, min: 1, max: 3, minLabel: a, maxLabel: b }\n`).join('');
  const result = validateSurvey(surveyYaml(`  - id: b\n    questions:\n${long}`, '  limits: { maxQuestionsPerPath: 3 }\n'));
  assert.deepEqual([...new Set(result.issues.map((issue) => issue.rule))], ['path-length']);
  assert.match(result.issues[0]!.message, /has 4 questions, more than the limit of 3/);

  const wide = Array.from({ length: 13 }, (_, index) => `{ id: o${index}, text: O, sets: [w${index}] }`).join(', ');
  assert.deepEqual(rules(surveyYaml(`  - id: b\n    questions:\n      - { id: wide, type: multiple, text: W, options: [${wide}] }\n`)), ['path-limit:']);
});

test('[G14] free text reachable by Beavers or Cubs fails validation', () => {
  const source = surveyYaml(`${roles}      - { id: help, type: panel, kind: help, text: Help }
      - { id: chat, type: text, comment: true, text: Anything else?, showIf: { all: [young-person] } }
`);

  const result = validateSurvey(source);
  assert.deepEqual(result.issues.map((issue) => `${issue.rule}:${issue.questionId}`), ['young-free-text:chat']);
  assert.match(result.issues[0]!.fix, /none: \[beavers, cubs\]/);
});

test('[G15] a comment question needs a help panel in its block', () => {
  const source = surveyYaml(`${roles}  - id: comments
    questions:
      - { id: chat, type: text, comment: true, text: Anything else?, showIf: { all: [adult] } }
`);

  assert.deepEqual(rules(source), ['comment-help:chat']);

  const info = surveyYaml(`${roles}  - id: comments
    questions:
      - { id: note, type: panel, kind: info, text: Note }
      - { id: chat, type: text, comment: true, text: Anything else?, showIf: { all: [adult] } }
`);

  assert.deepEqual(rules(info), ['comment-help:chat']);
});

test('duplicate IDs, system tags and bad breakdowns are reported', () => {
  const source = surveyYaml(`${roles}      - id: role
        type: single
        text: Again
        options: [{ id: a, text: A, sets: [source:open] }, { id: a, text: B }]
      - { id: rating, type: scale, text: R, min: 1, max: 5, minLabel: a, maxLabel: b }
`, '');

  const withReporting = source.replace('blocks:\n', 'reporting:\n  breakdowns: [rating, missing, role]\nblocks:\n');
  assert.deepEqual(rules(withReporting), ['duplicate-id:role', 'duplicate-id:role', 'system-tag:role', 'breakdown:rating', 'breakdown:missing']);
});

test('[G17] a reused question ID with new wording or options needs replaces', () => {
  const previous = fixture('survey.example.yaml');
  const reworded = previous.replace('id: example-2027', 'id: example-2028').replace('How supported do you feel in your role?', 'How much support do you get?');
  const result = validateSurvey(reworded, previous);
  assert.deepEqual(result.issues.map((issue) => `${issue.rule}:${issue.questionId}`), ['changed-question:support']);
  assert.match(result.issues[0]!.fix, /replaces: support/);

  const newOption = previous.replace('id: example-2027', 'id: example-2028').replace('{ id: over-5, text: Over 5 }', '{ id: over-5, text: More than 5 }');
  assert.deepEqual(rules(newOption, previous), ['changed-question:time']);

  const scale = previous.replace('id: example-2027', 'id: example-2028').replace('maxLabel: Very supported', 'maxLabel: Fully supported');
  assert.deepEqual(rules(scale, previous), ['changed-question:support']);

  const badReplaces = previous.replace('id: example-2027', 'id: example-2028').replace('      - id: support\n', '      - id: support\n        replaces: nothing-like-this\n');
  assert.deepEqual(rules(badReplaces, previous), ['unknown-replaces:support']);

  assert.deepEqual(rules(reworded.replace('id: example-2028', 'id: example-2027'), previous), [], 'wording fixes within one survey are allowed');
});

test('[G4] theme contrast is checked in both themes', () => {
  assert.ok(Math.abs(contrastRatio('#000000', '#ffffff') - 21) < 0.001);
  assert.ok(Math.abs(contrastRatio('#ffffff', '#000000') - 21) < 0.001);
  assert.deepEqual(validateTheme(defaultTheme), []);

  const faint = { ...defaultTheme, dark: { ...defaultTheme.dark, muted: '#33403f' } };
  const issues = validateTheme(faint);
  assert.deepEqual(issues.map((issue) => issue.rule), ['theme-contrast', 'theme-contrast']);
  assert.match(issues[0]!.message, /dark theme, muted on background/);
});

test('settings must match the survey and name real questions', () => {
  const settings = surveySettingsSchema.parse({
    surveyId: 'example-2027',
    opensAt: '2027-03-01T09:00:00+00:00',
    closesAt: '2027-03-31T23:59:00+01:00',
    organisationName: 'Example District',
    siteUrl: 'https://survey.example.org',
    resultsUrl: 'https://results.example.org',
    helpContact: { text: 'Contact the district team', email: 'help@example.org' },
    privacyContact: 'privacy@example.org',
    visibleQuestions: ['support', 'nope'],
    logos: { light: 'logo-light.svg', dark: 'logo-dark.svg', alt: 'Example District' },
  });

  const source = fixture('survey.example.yaml');

  assert.deepEqual(validateSurvey(source, undefined, { ...settings, visibleQuestions: ['support'] }).issues, []);
  assert.deepEqual(validateSurvey(source, undefined, settings).issues.map((issue) => `${issue.rule}:${issue.questionId}`), ['settings:nope']);
  assert.deepEqual(validateSurvey(source, undefined, { ...settings, surveyId: 'other', visibleQuestions: undefined }).issues.map((issue) => issue.rule), ['settings']);
  assert.deepEqual(validateSurvey(source, undefined, { ...settings, visibleQuestions: undefined, theme: { ...defaultTheme, light: { ...defaultTheme.light, helpText: '#777777' } } }).issues.map((issue) => issue.rule), ['theme-contrast']);
  const backwards = surveySettingsSchema.safeParse({ ...settings, closesAt: settings.opensAt });
  assert.equal(backwards.success, false);
  assert.deepEqual(backwards.error?.issues.map((issue) => [issue.path.join('.'), issue.message]), [['closesAt', 'closesAt must be after opensAt']]);
});

test('errors other than survey file errors are not swallowed', () => {
  assert.throws(() => validateSurvey(fixture('survey.example.yaml'), 'survey: {}'));
});

test('[G17] tags in multiple-choice options are checked, and a tag set early and again later is fine', () => {
  const source = surveyYaml(`${roles}      - id: pick
        type: multiple
        text: Pick
        options: [{ id: a, text: A, showIf: { all: [nowhere] } }, { id: b, text: B, sets: [adult] }, { id: b, text: C }]
      - { id: between, type: scale, text: Between, min: 1, max: 3, minLabel: a, maxLabel: b, showIf: { all: [adult] } }
`);

  assert.deepEqual(rules(source), ['duplicate-id:pick', 'unknown-tag:pick']);
});

test('[G17] a changed option in a multiple-choice question needs replaces', () => {
  const previous = fixture('survey.example.yaml');
  const changed = previous.replace('id: example-2027', 'id: example-2028').replace('{ id: network, text: Scout Network member, sets: [network] }', '{ id: network, text: Network member, sets: [network] }');
  assert.deepEqual(rules(changed, previous), ['changed-question:adult-roles']);
});
