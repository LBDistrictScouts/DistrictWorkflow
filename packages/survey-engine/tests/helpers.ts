import { readFileSync } from 'node:fs';
import { compileSurvey, parseSurveyFile } from '../src/compile.js';
import type { CompiledSurvey } from '../src/types.js';

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

export function compileFixture(name = 'survey.example.yaml'): CompiledSurvey {
  return compileSurvey(parseSurveyFile(fixture(name)));
}

/** Builds a survey file from blocks written as plain YAML, for rule-by-rule tests. */
export function surveyYaml(blocks: string, header = ''): string {
  return `survey:\n  id: rule-test\n  title: Rule test\n${header}blocks:\n${blocks}`;
}
