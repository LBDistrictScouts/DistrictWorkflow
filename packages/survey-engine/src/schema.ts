import { z } from 'zod';

// IDs appear in file names, URLs and database rows, so they are limited to lower-case words.
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use lower-case letters, numbers and hyphens');
const tag = z.string().regex(/^[a-z0-9][a-z0-9:-]{0,63}$/, 'Use lower-case letters, numbers, hyphens and colons');
const text = z.string().trim().min(1);

export const tagConditionSchema = z.strictObject({
  all: z.array(tag).optional(),
  any: z.array(tag).optional(),
  none: z.array(tag).optional(),
});

const optionSchema = z.strictObject({
  id,
  text,
  sets: z.array(tag).default([]),
  showIf: tagConditionSchema.optional(),
  preselectIf: tagConditionSchema.optional(),
});

const questionFields = {
  id,
  text,
  help: text.optional(),
  required: z.boolean().optional(),
  showIf: tagConditionSchema.optional(),
  showInResults: z.boolean().optional(),
  replaces: id.optional(),
};

const choiceSchema = z.strictObject({
  ...questionFields,
  type: z.enum(['single', 'multiple']),
  options: z.array(optionSchema).min(1),
});

const scaleSchema = z.strictObject({
  ...questionFields,
  type: z.literal('scale'),
  min: z.int(),
  max: z.int(),
  minLabel: text,
  maxLabel: text,
}).refine((scale) => scale.max > scale.min, { message: 'max must be greater than min', path: ['max'] });

const textSchema = z.strictObject({
  ...questionFields,
  type: z.literal('text'),
  maxLength: z.int().positive().max(1000).optional(),
  comment: z.boolean().default(false),
});

const panelSchema = z.strictObject({
  id,
  type: z.literal('panel'),
  kind: z.enum(['help', 'info']).default('info'),
  text,
  showIf: tagConditionSchema.optional(),
});

export const blockItemSchema = z.union([choiceSchema, scaleSchema, textSchema, panelSchema]);

export const surveyFileSchema = z.strictObject({
  survey: z.strictObject({
    id,
    title: text,
    limits: z.strictObject({
      maxPaths: z.int().positive().max(4096).default(512),
      maxQuestionsPerPath: z.int().positive().max(200).default(60),
      maxTextLength: z.int().positive().max(1000).default(1000),
    }).prefault({}),
  }),
  reporting: z.strictObject({ breakdowns: z.array(id).default([]) }).prefault({}),
  blocks: z.array(z.strictObject({ id, title: text.optional(), questions: z.array(blockItemSchema).min(1) })).min(1),
});

export type SurveyFile = z.output<typeof surveyFileSchema>;

const colour = z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a six-digit hex colour such as #7413dc');

export const themeColoursSchema = z.strictObject({
  background: colour,
  surface: colour,
  text: colour,
  muted: colour,
  primary: colour,
  onPrimary: colour,
  accent: colour,
  link: colour,
  focus: colour,
  helpBackground: colour,
  helpText: colour,
});

export type ThemeColours = z.output<typeof themeColoursSchema>;

export const defaultTheme = {
  light: {
    background: '#f5f8f8',
    surface: '#ffffff',
    text: '#172329',
    muted: '#66747b',
    primary: '#7413dc',
    onPrimary: '#ffffff',
    accent: '#088486',
    link: '#7413dc',
    focus: '#7413dc',
    helpBackground: '#ffe627',
    helpText: '#000000',
  },
  dark: {
    background: '#10191c',
    surface: '#162226',
    text: '#f4f8f8',
    muted: '#aab9bc',
    primary: '#7413dc',
    onPrimary: '#ffffff',
    accent: '#088486',
    link: '#b78cf2',
    focus: '#b78cf2',
    helpBackground: '#ffe627',
    helpText: '#000000',
  },
} satisfies { light: ThemeColours; dark: ThemeColours };

const isoDateTime = z.iso.datetime({ offset: true });

export const surveySettingsSchema = z.strictObject({
  surveyId: id,
  opensAt: isoDateTime,
  closesAt: isoDateTime,
  organisationName: text,
  siteUrl: z.url(),
  resultsUrl: z.url(),
  helpContact: z.strictObject({ text, email: z.email().optional(), phone: text.optional() }),
  privacyContact: z.email(),
  reviewerTag: tag.default('survey-reviewer'),
  visibleQuestions: z.array(id).optional(),
  breakdowns: z.array(id).optional(),
  logos: z.strictObject({ light: text, dark: text, alt: text }),
  theme: z.strictObject({ light: themeColoursSchema, dark: themeColoursSchema }).default(defaultTheme),
}).refine((settings) => Date.parse(settings.closesAt) > Date.parse(settings.opensAt), { message: 'closesAt must be after opensAt', path: ['closesAt'] });

export type SurveySettings = z.output<typeof surveySettingsSchema>;

// The compiled survey has every default filled in, so each field is required.
const compiledOptionSchema = z.strictObject({
  id,
  text,
  sets: z.array(tag),
  showIf: tagConditionSchema.optional(),
  preselectIf: tagConditionSchema.optional(),
});

const compiledQuestionFields = {
  id,
  text,
  help: text.optional(),
  required: z.boolean(),
  showIf: tagConditionSchema.optional(),
  showInResults: z.boolean(),
  replaces: id.optional(),
};

const compiledItemSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...compiledQuestionFields, type: z.literal('single'), options: z.array(compiledOptionSchema).min(1) }),
  z.strictObject({ ...compiledQuestionFields, type: z.literal('multiple'), options: z.array(compiledOptionSchema).min(1) }),
  z.strictObject({ ...compiledQuestionFields, type: z.literal('scale'), min: z.int(), max: z.int(), minLabel: text, maxLabel: text }),
  z.strictObject({ ...compiledQuestionFields, type: z.literal('text'), maxLength: z.int().positive().max(1000), comment: z.boolean() }),
  z.strictObject({ id, type: z.literal('panel'), kind: z.enum(['help', 'info']), text, showIf: tagConditionSchema.optional() }),
]);

export const compiledSurveySchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  surveyId: id,
  title: text,
  fingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  limits: z.strictObject({ maxPaths: z.int().positive(), maxQuestionsPerPath: z.int().positive(), maxTextLength: z.int().positive().max(1000) }),
  reporting: z.strictObject({ breakdowns: z.array(id) }),
  blocks: z.array(z.strictObject({ id, title: text.optional(), items: z.array(compiledItemSchema).min(1) })).min(1),
});
