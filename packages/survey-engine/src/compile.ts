import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { surveyFileSchema, type SurveyFile } from './schema.js';
import type { Block, BlockItem, CompiledSurvey, TagCondition } from './types.js';
import { isQuestion } from './types.js';

export class SurveyFileError extends Error {
  readonly issues: { path: string; message: string }[];

  constructor(issues: { path: string; message: string }[]) {
    super(`Survey file is invalid: ${issues.map((issue) => `${issue.path || '(file)'}: ${issue.message}`).join('; ')}`);
    this.name = 'SurveyFileError';
    this.issues = issues;
  }
}

/** Reads a survey file from YAML (or JSON) text and checks its structure. */
export function parseSurveyFile(source: string): SurveyFile {
  let data: ReturnType<typeof parse>;

  try {
    data = parse(source);
  } catch (error) {
    throw new SurveyFileError([{ path: '', message: error instanceof Error ? error.message : 'Not valid YAML' }]);
  }

  const result = surveyFileSchema.safeParse(data);

  if (!result.success) throw new SurveyFileError(result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })));

  return result.data;
}

function condition(value: TagCondition | undefined): TagCondition | undefined {
  if (!value) return undefined;
  const result: TagCondition = {};

  if (value.all?.length) result.all = [...value.all];

  if (value.any?.length) result.any = [...value.any];

  if (value.none?.length) result.none = [...value.none];

  return Object.keys(result).length > 0 ? result : undefined;
}

function compileItem(item: SurveyFile['blocks'][number]['questions'][number], maxTextLength: number): BlockItem {
  if (item.type === 'panel') return { id: item.id, type: 'panel', kind: item.kind, text: item.text, showIf: condition(item.showIf) };

  const base = {
    id: item.id,
    text: item.text,
    help: item.help,
    showIf: condition(item.showIf),
    replaces: item.replaces,
  };

  switch (item.type) {
    case 'single':
    case 'multiple':
      return {
        ...base,
        type: item.type,
        required: item.required ?? true,
        showInResults: item.showInResults ?? true,
        options: item.options.map((option) => ({ id: option.id, text: option.text, sets: option.sets, showIf: condition(option.showIf), preselectIf: condition(option.preselectIf) })),
      };
    case 'scale':
      return { ...base, type: 'scale', required: item.required ?? true, showInResults: item.showInResults ?? true, min: item.min, max: item.max, minLabel: item.minLabel, maxLabel: item.maxLabel };
    case 'text':
      return { ...base, type: 'text', required: item.required ?? false, showInResults: false, comment: item.comment, maxLength: Math.min(item.maxLength ?? maxTextLength, maxTextLength) };
  }
}

// Drops undefined fields so the compiled JSON and its fingerprint do not depend on how the file was written.
function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/**
 * The fingerprint covers what routing and stored answers depend on: question IDs, types, options,
 * conditions, ranges and the breakdown list. Wording, help text and dates are left out, so fixing a
 * typo does not discard saved drafts.
 */
export function fingerprintSurvey(survey: Pick<CompiledSurvey, 'blocks' | 'reporting'>): string {
  const routing = survey.blocks.map((block) => ({
    id: block.id,
    items: block.items.map((item) => {
      if (!isQuestion(item)) return { id: item.id, type: item.type, showIf: item.showIf ?? null };
      const shared = { id: item.id, type: item.type, required: item.required, showIf: item.showIf ?? null };

      if (item.type === 'scale') return { ...shared, min: item.min, max: item.max };

      if (item.type === 'text') return { ...shared, maxLength: item.maxLength, comment: item.comment };

      return { ...shared, options: item.options.map((option) => ({ id: option.id, sets: option.sets, showIf: option.showIf ?? null, preselectIf: option.preselectIf ?? null })) };
    }),
  }));

  const canonical = JSON.stringify({ blocks: routing, breakdowns: survey.reporting.breakdowns });

  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

/** Turns a checked survey file into the compiled form used by the site, the response Lambda and DistrictStatistics. */
export function compileSurvey(file: SurveyFile): CompiledSurvey {
  const { maxTextLength } = file.survey.limits;
  const blocks: Block[] = file.blocks.map((block) => ({ id: block.id, title: block.title, items: block.questions.map((item) => compileItem(item, maxTextLength)) }));
  const reporting = { breakdowns: [...file.reporting.breakdowns] };
  const compiled = clean({ blocks, reporting });

  return {
    schemaVersion: '1.0',
    surveyId: file.survey.id,
    title: file.survey.title,
    fingerprint: fingerprintSurvey(compiled),
    limits: { ...file.survey.limits },
    reporting: compiled.reporting,
    blocks: compiled.blocks,
  };
}
