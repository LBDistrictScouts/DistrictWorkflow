import { compileSurvey, parseSurveyFile, SurveyFileError } from './compile.js';
import { enumeratePaths } from './paths.js';
import { type SurveySettings, type ThemeColours } from './schema.js';
import type { BlockItem, CompiledSurvey, Question, TagCondition, ValidationIssue, ValidationResult } from './types.js';
import { isQuestion, systemTags } from './types.js';

// Young people in these sections never see free text, because nobody can respond to a young child's comment straight away.
export const noFreeTextTags = ['beavers', 'cubs'];

const reservedTags: ReadonlySet<string> = new Set(systemTags);

function conditionTags(condition: TagCondition | undefined): string[] {
  return [...(condition?.all ?? []), ...(condition?.any ?? []), ...(condition?.none ?? [])];
}

function itemConditions(item: BlockItem): { tags: string[]; where: string }[] {
  const own = { tags: conditionTags(item.showIf), where: 'showIf' };

  if (!isQuestion(item) || (item.type !== 'single' && item.type !== 'multiple')) return [own];

  return [own, ...item.options.map((option) => ({ tags: [...conditionTags(option.showIf), ...conditionTags(option.preselectIf)], where: `option '${option.id}'` }))];
}

function questionSummary(question: Question): string {
  const options = question.type === 'single' || question.type === 'multiple' ? question.options.map((option) => `${option.id}=${option.text}`) : [];
  const scale = question.type === 'scale' ? [question.min, question.max, question.minLabel, question.maxLabel] : [];

  return JSON.stringify([question.type, question.text, options, scale]);
}

function checkIds(survey: CompiledSurvey, issues: ValidationIssue[]): void {
  const seen = new Set<string>();

  for (const block of survey.blocks) {
    for (const item of [block, ...block.items]) {
      if (seen.has(item.id)) issues.push({ rule: 'duplicate-id', questionId: item.id, message: `The ID '${item.id}' is used more than once.`, fix: 'Give each block, question and panel its own ID.' });
      seen.add(item.id);
    }

    for (const item of block.items) {
      if (!isQuestion(item) || (item.type !== 'single' && item.type !== 'multiple')) continue;
      const ids = item.options.map((option) => option.id);

      if (new Set(ids).size !== ids.length) issues.push({ rule: 'duplicate-id', questionId: item.id, message: `Question '${item.id}' has two options with the same ID.`, fix: 'Give each option in a question its own ID.' });
    }
  }
}

function checkTags(survey: CompiledSurvey, issues: ValidationIssue[]): void {
  const items = survey.blocks.flatMap((block) => block.items);
  const setBy = new Map<string, number>();

  items.forEach((item, index) => {
    if (!isQuestion(item) || (item.type !== 'single' && item.type !== 'multiple')) return;

    for (const option of item.options) {
      for (const tag of option.sets) {
        if (reservedTags.has(tag)) {
          issues.push({ rule: 'system-tag', questionId: item.id, message: `Option '${option.id}' of '${item.id}' sets the system tag '${tag}'.`, fix: 'Remove it. The site sets source tags itself.' });
        } else if (!setBy.has(tag)) {
          setBy.set(tag, index);
        }
      }
    }
  });

  items.forEach((item, index) => {
    for (const { tags, where } of itemConditions(item)) {
      for (const tag of tags) {
        if (reservedTags.has(tag)) continue;
        const first = setBy.get(tag);

        if (first === undefined) {
          issues.push({ rule: 'unknown-tag', questionId: item.id, message: `'${item.id}' ${where} uses the tag '${tag}', which no answer sets.`, fix: `Check the spelling, or add an option with 'sets: [${tag}]' to an earlier question.` });
        } else if (first >= index) {
          issues.push({ rule: 'later-tag', questionId: item.id, message: `'${item.id}' ${where} uses the tag '${tag}', which is set only by '${items[first]!.id}' at or after this point.`, fix: `Move '${item.id}' after '${items[first]!.id}', or set the tag earlier.` });
        }
      }
    }
  });
}

function checkPaths(survey: CompiledSurvey, issues: ValidationIssue[]): ValidationResult['paths'] {
  const { paths, reached, overflow } = enumeratePaths(survey);

  if (overflow) {
    issues.push({ rule: 'path-limit', message: `The survey has more than ${survey.limits.maxPaths} question paths.`, fix: 'Simplify the conditions, or raise survey.limits.maxPaths if every path has been reviewed.' });

    return [];
  }

  for (const block of survey.blocks) {
    for (const item of block.items) {
      if (!reached.has(item.id)) issues.push({ rule: 'unreachable', questionId: item.id, message: `'${item.id}' is not shown on any path, so its condition can never be met.`, fix: 'Correct its showIf condition or remove it.' });
    }
  }

  const questions = new Map(survey.blocks.flatMap((block) => block.items).filter(isQuestion).map((question) => [question.id, question]));
  const reported = new Set<string>();

  for (const path of paths) {
    if (path.questions.length > survey.limits.maxQuestionsPerPath) {
      issues.push({ rule: 'path-length', message: `The path for tags [${path.tags.join(', ')}] has ${path.questions.length} questions, more than the limit of ${survey.limits.maxQuestionsPerPath}.`, fix: 'Shorten that path, or raise survey.limits.maxQuestionsPerPath.' });
    }

    if (!path.tags.some((tag) => noFreeTextTags.includes(tag))) continue;

    for (const id of path.questions) {
      if (questions.get(id)?.type !== 'text' || reported.has(id)) continue;
      reported.add(id);
      issues.push({ rule: 'young-free-text', questionId: id, message: `Free-text question '${id}' can be reached by ${noFreeTextTags.join(' or ')}.`, fix: `Add 'none: [${noFreeTextTags.join(', ')}]' to its showIf condition.` });
    }
  }

  return paths;
}

function checkComments(survey: CompiledSurvey, issues: ValidationIssue[]): void {
  for (const block of survey.blocks) {
    const hasHelp = block.items.some((item) => item.type === 'panel' && item.kind === 'help');

    for (const item of block.items) {
      if (item.type === 'text' && item.comment && !hasHelp) {
        issues.push({ rule: 'comment-help', questionId: item.id, message: `Comment question '${item.id}' has no help panel in block '${block.id}'.`, fix: "Add a panel with 'kind: help' to the same block, saying comments are not read straight away and who to contact for help now." });
      }
    }
  }
}

function checkReporting(survey: CompiledSurvey, issues: ValidationIssue[]): void {
  const questions = new Map(survey.blocks.flatMap((block) => block.items).filter(isQuestion).map((question) => [question.id, question]));

  for (const id of survey.reporting.breakdowns) {
    const question = questions.get(id);

    if (!question) issues.push({ rule: 'breakdown', questionId: id, message: `Breakdown '${id}' is not a question in this survey.`, fix: 'List only question IDs in reporting.breakdowns.' });
    else if (question.type !== 'single' && question.type !== 'multiple') issues.push({ rule: 'breakdown', questionId: id, message: `Breakdown '${id}' is a ${question.type} question.`, fix: 'Use single or multiple choice questions for breakdowns.' });
  }
}

function checkPrevious(survey: CompiledSurvey, previous: CompiledSurvey, issues: ValidationIssue[]): void {
  const before = new Map(previous.blocks.flatMap((block) => block.items).filter(isQuestion).map((question) => [question.id, question]));

  for (const question of survey.blocks.flatMap((block) => block.items).filter(isQuestion)) {
    const old = before.get(question.id);

    if (old && questionSummary(old) !== questionSummary(question)) {
      issues.push({ rule: 'changed-question', questionId: question.id, message: `Question '${question.id}' has different wording or options from ${previous.surveyId}.`, fix: `Restore the previous wording, or give it a new ID with 'replaces: ${question.id}' so results are not compared across years.` });
    }

    if (question.replaces && !before.has(question.replaces)) {
      issues.push({ rule: 'unknown-replaces', questionId: question.id, message: `'${question.id}' replaces '${question.replaces}', which is not in ${previous.surveyId}.`, fix: 'Name a question ID from the previous survey, or remove replaces.' });
    }
  }
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r, g, b] = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));

  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two six-digit hex colours. */
export function contrastRatio(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);

  return (light! + 0.05) / (dark! + 0.05);
}

// Foreground, background and the minimum ratio. Text needs 4.5:1 and focus outlines 3:1.
export const requiredColourPairs: [keyof ThemeColours, keyof ThemeColours, number][] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['muted', 'background', 4.5],
  ['muted', 'surface', 4.5],
  ['onPrimary', 'primary', 4.5],
  ['link', 'background', 4.5],
  ['link', 'surface', 4.5],
  ['focus', 'background', 3],
  ['focus', 'surface', 3],
  ['helpText', 'helpBackground', 4.5],
];

export function validateTheme(theme: SurveySettings['theme']): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const mode of ['light', 'dark'] as const) {
    for (const [foreground, background, minimum] of requiredColourPairs) {
      const ratio = contrastRatio(theme[mode][foreground], theme[mode][background]);

      if (ratio < minimum) {
        issues.push({ rule: 'theme-contrast', message: `In the ${mode} theme, ${foreground} on ${background} has a contrast of ${ratio.toFixed(2)}:1, below ${minimum}:1.`, fix: `Darken or lighten ${foreground} or ${background} in the ${mode} theme.` });
      }
    }
  }

  return issues;
}

function checkSettings(survey: CompiledSurvey, settings: SurveySettings, issues: ValidationIssue[]): void {
  const ids = new Set(survey.blocks.flatMap((block) => block.items).filter(isQuestion).map((question) => question.id));

  if (settings.surveyId !== survey.surveyId) issues.push({ rule: 'settings', message: `The settings are for '${settings.surveyId}', not '${survey.surveyId}'.`, fix: 'Use settings with the same surveyId as the survey file.' });

  for (const id of [...(settings.visibleQuestions ?? []), ...(settings.breakdowns ?? [])]) {
    if (!ids.has(id)) issues.push({ rule: 'settings', questionId: id, message: `The settings name '${id}', which is not a question in this survey.`, fix: 'Remove it from visibleQuestions or breakdowns.' });
  }

  issues.push(...validateTheme(settings.theme));
}

/**
 * Runs every validation rule over a survey file. `previousSource` is last year's survey file,
 * used to catch reused question IDs whose meaning has changed.
 */
export function validateSurvey(source: string, previousSource?: string, settings?: SurveySettings): ValidationResult {
  let survey: CompiledSurvey;

  try {
    survey = compileSurvey(parseSurveyFile(source));
  } catch (error) {
    if (!(error instanceof SurveyFileError)) throw error;

    return { ok: false, paths: [], issues: error.issues.map((issue) => ({ rule: 'schema', message: `${issue.path || 'The file'}: ${issue.message}`, fix: 'Correct the survey file so it matches the survey format.' })) };
  }

  const issues: ValidationIssue[] = [];
  checkIds(survey, issues);
  checkTags(survey, issues);
  checkComments(survey, issues);
  checkReporting(survey, issues);
  const paths = checkPaths(survey, issues);

  if (previousSource !== undefined) {
    const previous = compileSurvey(parseSurveyFile(previousSource));

    if (previous.surveyId !== survey.surveyId) checkPrevious(survey, previous, issues);
  }

  if (settings) checkSettings(survey, settings, issues);

  return { ok: issues.length === 0, issues, paths, compiled: survey };
}
