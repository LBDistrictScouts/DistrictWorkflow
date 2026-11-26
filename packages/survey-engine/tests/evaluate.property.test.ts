import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { evaluateSurvey, matchesCondition, withoutStaleAnswers } from '../src/evaluate.js';
import { enumeratePaths } from '../src/paths.js';
import { compileSurvey, parseSurveyFile } from '../src/compile.js';
import type { Answers, AnswerValue, CompiledSurvey, TagCondition } from '../src/types.js';
import { isQuestion, systemTags } from '../src/types.js';
import { compileFixture } from './helpers.js';

const tagPool = ['a', 'b', 'c', 'd', 'e', 'f'];

const conditionArbitrary: fc.Arbitrary<TagCondition | undefined> = fc.option(
  fc.record({ all: fc.subarray(tagPool, { maxLength: 2 }), any: fc.subarray(tagPool, { maxLength: 2 }), none: fc.subarray(tagPool, { maxLength: 2 }) }, { requiredKeys: [] }),
  { nil: undefined },
);

// Generates small surveys where any question can set tags and any question can depend on them.
const surveyArbitrary: fc.Arbitrary<CompiledSurvey> = fc
  .array(
    fc.record({
      type: fc.constantFrom('single', 'multiple', 'scale'),
      required: fc.boolean(),
      showIf: conditionArbitrary,
      options: fc.array(fc.subarray(tagPool, { maxLength: 2 }), { minLength: 1, maxLength: 3 }),
    }),
    { minLength: 1, maxLength: 7 },
  )
  .map((questions) => {
    const yaml = {
      survey: { id: 'generated', title: 'Generated', limits: { maxPaths: 4096 } },
      blocks: [{
        id: 'only',
        questions: questions.map((question, index) => question.type === 'scale'
          ? { id: `q${index}`, type: 'scale', text: 'Q', required: question.required, showIf: question.showIf, min: 1, max: 3, minLabel: 'Low', maxLabel: 'High' }
          : { id: `q${index}`, type: question.type, text: 'Q', required: question.required, showIf: question.showIf, options: question.options.map((sets, option) => ({ id: `o${option}`, text: 'O', sets })) }),
      }],
    };

    return compileSurvey(parseSurveyFile(JSON.stringify(yaml)));
  });

/** Answers each visible question in turn with a random valid answer, the way a real person would. */
function answerRandomly(survey: CompiledSurvey, source: string, choose: (count: number) => number): Answers {
  const answers: Answers = {};

  for (let step = 0; step < 100; step += 1) {
    const { visible } = evaluateSurvey(survey, answers, [source]);
    const next = visible.find(({ item }) => isQuestion(item) && !(item.id in answers));

    if (!next || !isQuestion(next.item)) return answers;

    const { item, options } = next;
    let value: AnswerValue | undefined;

    if (item.type === 'scale') value = 1 + choose(3);
    else if (item.type === 'single' && options.length > 0) value = options[choose(options.length)]!.id;
    else if (item.type === 'multiple') value = options.filter(() => choose(2) === 1).map((option) => option.id);

    // An empty answer to a required question is left as an explicit skip, matching the enumerated "no tags" branch only when allowed.
    if (item.type === 'multiple' && item.required && Array.isArray(value) && value.length === 0 && options.length > 0) value = [options[0]!.id];
    answers[item.id] = value ?? '';
  }

  return answers;
}

test('[G1] every question a respondent sees has its condition met by earlier answers', () => {
  const survey = compileFixture();
  fc.assert(fc.property(fc.constantFrom(...systemTags), fc.infiniteStream(fc.nat()), (source, stream) => {
    const iterator = stream[Symbol.iterator]();
    const answers = answerRandomly(survey, source, (count) => iterator.next().value % count);
    const tags = new Set<string>([source]);

    for (const { item, options } of evaluateSurvey(survey, answers, [source]).visible) {
      assert.ok(matchesCondition(item.showIf, tags), `${item.id} shown without its condition`);

      if (!isQuestion(item) || (item.type !== 'single' && item.type !== 'multiple')) continue;
      const value = answers[item.id];
      const selected = Array.isArray(value) ? value : [value];

      for (const option of options) if (selected.includes(option.id)) for (const tag of option.sets) tags.add(tag);
    }
  }));
});

test('[G1] every routed path matches one of the enumerated paths, in generated surveys', () => {
  fc.assert(fc.property(surveyArbitrary, fc.constantFrom(...systemTags), fc.infiniteStream(fc.nat()), (survey, source, stream) => {
    const iterator = stream[Symbol.iterator]();
    const answers = answerRandomly(survey, source, (count) => iterator.next().value % count);
    const evaluation = evaluateSurvey(survey, answers, [source]);
    const questions = evaluation.visible.filter(({ item }) => isQuestion(item)).map(({ item }) => item.id).join(',');
    const { paths, overflow } = enumeratePaths(survey);

    fc.pre(!overflow);
    const matching = paths.filter((path) => path.tags.includes(source) && path.questions.join(',') === questions);
    assert.ok(matching.length > 0, `path ${questions} for ${source} was not enumerated`);
  }), { numRuns: 300 });
});

test('removing stale answers is idempotent and leaves nothing stale', () => {
  const survey = compileFixture();
  const ids = survey.blocks.flatMap((block) => block.items).filter(isQuestion).map((question) => question.id);
  const value = fc.oneof(fc.constantFrom('adult', 'young-person', 'scouts', 'cubs', 'yes', 'over-5'), fc.subarray(['parent', 'volunteer', 'network', 'cubs']), fc.integer({ min: 1, max: 5 }));

  fc.assert(fc.property(fc.dictionary(fc.constantFrom(...ids), value), (answers) => {
    const cleaned = withoutStaleAnswers(survey, answers, ['source:open']);
    assert.deepEqual(evaluateSurvey(survey, cleaned, ['source:open']).staleAnswers, []);
    assert.deepEqual(withoutStaleAnswers(survey, cleaned, ['source:open']), cleaned);
    assert.deepEqual(evaluateSurvey(survey, cleaned, ['source:open']).tags, evaluateSurvey(survey, answers, ['source:open']).tags);
  }));
});
