// Writes the JSON Schemas in schemas/ from the zod definitions. A test fails if they drift.
import { writeFileSync } from 'node:fs';
import { schemaFiles } from '../tests/schema-files.js';

for (const [path, schema] of Object.entries(schemaFiles())) writeFileSync(new URL(`../${path}`, import.meta.url), `${JSON.stringify(schema, null, 2)}\n`);
