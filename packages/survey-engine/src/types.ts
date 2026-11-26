// Types shared by the survey file, the compiled survey and the routing functions.

export const systemTags = ['source:open', 'source:tracked'] as const;

export type SystemTag = (typeof systemTags)[number];

export type TagCondition = {
  all?: string[];
  any?: string[];
  none?: string[];
};

export type AnswerOption = {
  id: string;
  text: string;
  sets: string[];
  showIf?: TagCondition;
  preselectIf?: TagCondition;
};

type QuestionBase = {
  id: string;
  text: string;
  help?: string;
  required: boolean;
  showIf?: TagCondition;
  showInResults: boolean;
  replaces?: string;
};

export type ChoiceQuestion = QuestionBase & {
  type: 'single' | 'multiple';
  options: AnswerOption[];
};

export type ScaleQuestion = QuestionBase & {
  type: 'scale';
  min: number;
  max: number;
  minLabel: string;
  maxLabel: string;
};

export type TextQuestion = QuestionBase & {
  type: 'text';
  maxLength: number;
  comment: boolean;
};

export type Question = ChoiceQuestion | ScaleQuestion | TextQuestion;

export type Panel = {
  id: string;
  type: 'panel';
  kind: 'help' | 'info';
  text: string;
  showIf?: TagCondition;
};

export type BlockItem = Question | Panel;

export type Block = {
  id: string;
  title?: string;
  items: BlockItem[];
};

export type SurveyLimits = {
  maxPaths: number;
  maxQuestionsPerPath: number;
  maxTextLength: number;
};

export type CompiledSurvey = {
  schemaVersion: '1.0';
  surveyId: string;
  title: string;
  fingerprint: string;
  limits: SurveyLimits;
  reporting: { breakdowns: string[] };
  blocks: Block[];
};

export type AnswerValue = string | string[] | number;

export type Answers = Record<string, AnswerValue>;

export type AnswerErrorCode = 'required' | 'invalid_option' | 'invalid_value' | 'too_long' | 'unknown_question';

export type AnswerError = {
  questionId: string;
  code: AnswerErrorCode;
};

export type VisibleItem = {
  blockId: string;
  item: BlockItem;
  options: AnswerOption[];
};

export type Evaluation = {
  visible: VisibleItem[];
  tags: string[];
  staleAnswers: string[];
  errors: AnswerError[];
};

export type QuestionPath = {
  tags: string[];
  questions: string[];
};

export type ValidationIssue = {
  rule: string;
  questionId?: string;
  message: string;
  fix: string;
};

export type ValidationResult = {
  ok: boolean;
  issues: ValidationIssue[];
  paths: QuestionPath[];
  compiled?: CompiledSurvey;
};

export function isQuestion(item: BlockItem): item is Question {
  return item.type !== 'panel';
}
