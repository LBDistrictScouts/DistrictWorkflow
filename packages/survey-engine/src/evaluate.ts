import type { AnswerError, AnswerOption, Answers, AnswerValue, CompiledSurvey, Evaluation, Question, TagCondition, VisibleItem } from './types.js';
import { isQuestion } from './types.js';

export function matchesCondition(condition: TagCondition | undefined, tags: ReadonlySet<string>): boolean {
  if (!condition) return true;

  if (condition.all && !condition.all.every((tag) => tags.has(tag))) return false;

  if (condition.any && condition.any.length > 0 && !condition.any.some((tag) => tags.has(tag))) return false;

  if (condition.none && condition.none.some((tag) => tags.has(tag))) return false;

  return true;
}

export function visibleOptions(question: Question, tags: ReadonlySet<string>): AnswerOption[] {
  if (question.type !== 'single' && question.type !== 'multiple') return [];

  return question.options.filter((option) => matchesCondition(option.showIf, tags));
}

function isEmpty(value: AnswerValue | undefined): boolean {
  if (value === undefined) return true;

  if (Array.isArray(value)) return value.length === 0;

  return value === '';
}

// Checks one answer against its question and returns the options it selected.
function checkAnswer(question: Question, options: AnswerOption[], value: AnswerValue): AnswerError['code'] | AnswerOption[] {
  // Keyed by answer value, so a number never matches an option ID.
  const byId = new Map<AnswerValue, AnswerOption>(options.map((option) => [option.id, option]));

  switch (question.type) {
    case 'single': {
      const option = byId.get(value);

      return option ? [option] : 'invalid_option';
    }

    case 'multiple': {
      if (!Array.isArray(value) || new Set(value).size !== value.length) return 'invalid_option';

      const selected = value.flatMap((id) => byId.get(id) ?? []);

      return selected.length === value.length ? selected : 'invalid_option';
    }

    case 'scale':
      return Number.isInteger(value) && Number(value) >= question.min && Number(value) <= question.max ? [] : 'invalid_value';

    // Text is the last type, written as the default so no branch is left for an impossible type.
    default:
      if (Array.isArray(value) || Number.isFinite(value)) return 'invalid_value';

      return String(value).length > question.maxLength ? 'too_long' : [];
  }
}

/**
 * Works out which questions one person sees from their answers so far.
 *
 * Questions are visited in order, so a question can depend only on tags set by earlier answers.
 * An answer to a question that is not visible is reported in `staleAnswers` and sets no tags.
 */
export function evaluateSurvey(survey: CompiledSurvey, answers: Answers, systemTags: readonly string[]): Evaluation {
  const tags = new Set<string>(systemTags);
  const visible: VisibleItem[] = [];
  const errors: AnswerError[] = [];
  const seen = new Set<string>();

  for (const block of survey.blocks) {
    for (const item of block.items) {
      if (!matchesCondition(item.showIf, tags)) continue;

      if (!isQuestion(item)) {
        visible.push({ blockId: block.id, item, options: [] });
        continue;
      }

      const options = visibleOptions(item, tags);
      visible.push({ blockId: block.id, item, options });
      seen.add(item.id);

      const value = answers[item.id];

      if (isEmpty(value)) {
        if (item.required) errors.push({ questionId: item.id, code: 'required' });
        continue;
      }

      const result = checkAnswer(item, options, value!);

      if (!Array.isArray(result)) {
        errors.push({ questionId: item.id, code: result });
        continue;
      }

      for (const option of result) for (const tag of option.sets) tags.add(tag);
    }
  }

  const known = new Set(survey.blocks.flatMap((block) => block.items.map((item) => item.id)));
  const staleAnswers: string[] = [];

  for (const id of Object.keys(answers)) {
    if (!known.has(id)) errors.push({ questionId: id, code: 'unknown_question' });
    else if (!seen.has(id) && !isEmpty(answers[id])) staleAnswers.push(id);
  }

  return { visible, tags: [...tags].sort(), staleAnswers, errors };
}

/**
 * Fills in options marked `preselectIf` for questions that are visible and not yet answered.
 * A tracked link uses this to preselect the Volunteer role.
 */
export function defaultAnswers(survey: CompiledSurvey, answers: Answers, systemTags: readonly string[]): Answers {
  const result: Answers = { ...answers };
  const considered = new Set<string>();

  // Each pass answers at most one question, because a preselected answer can reveal later questions.
  for (;;) {
    const evaluation = evaluateSurvey(survey, result, systemTags);
    const tags = new Set(evaluation.tags);
    const next = evaluation.visible.find(({ item }) => isQuestion(item) && !considered.has(item.id) && isEmpty(result[item.id]));

    if (!next || !isQuestion(next.item)) return result;

    considered.add(next.item.id);
    const preselected = next.options.filter((option) => option.preselectIf && matchesCondition(option.preselectIf, tags)).map((option) => option.id);

    if (preselected.length > 0) result[next.item.id] = next.item.type === 'multiple' ? preselected : preselected[0]!;
  }
}

/**
 * Removes answers that no longer belong on the person's path.
 * Stale answers set no tags, so removing them never changes which questions are visible.
 */
export function withoutStaleAnswers(survey: CompiledSurvey, answers: Answers, systemTags: readonly string[]): Answers {
  const { staleAnswers } = evaluateSurvey(survey, answers, systemTags);

  return Object.fromEntries(Object.entries(answers).filter(([id]) => !staleAnswers.includes(id)));
}
