import { z } from 'zod';
import { compiledSurveySchema, surveyFileSchema, surveySettingsSchema } from '../src/schema.js';

function document(id: string, title: string, schema: z.ZodType, io: 'input' | 'output') {
  return { $id: `https://github.com/LBDistrictScouts/DistrictWorkflow/packages/survey-engine/schemas/${id}`, title, ...z.toJSONSchema(schema, { io, target: 'draft-2020-12' }) };
}

/** The checked-in JSON Schemas, keyed by path from the package root. */
export function schemaFiles() {
  return {
    'schemas/survey.v1.json': document('survey.v1.json', 'Survey file', surveyFileSchema, 'input'),
    'schemas/compiled-survey.v1.json': document('compiled-survey.v1.json', 'Compiled survey', compiledSurveySchema, 'output'),
    'schemas/settings.v1.json': document('settings.v1.json', 'Survey settings', surveySettingsSchema, 'input'),
  };
}
