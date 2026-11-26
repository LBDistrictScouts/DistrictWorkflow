# @lbdistrictscouts/survey-engine

Survey definitions, question routing, path enumeration, validation and fingerprints for the district survey.
DistrictWorkflow's survey settings page imports it from the workspace; DistrictSurvey's site, response Lambda and
`yarn survey:validate` install a pinned published version.

| Entry | Contents | Runs in |
| --- | --- | --- |
| `@lbdistrictscouts/survey-engine` | `evaluateSurvey`, `defaultAnswers`, `withoutStaleAnswers`, `enumeratePaths` and the types | Browsers and Node.js |
| `@lbdistrictscouts/survey-engine/compiler` | `parseSurveyFile`, `compileSurvey`, `fingerprintSurvey` and the zod schemas | Node.js |
| `@lbdistrictscouts/survey-engine/validator` | `validateSurvey`, `validateTheme`, `contrastRatio` | Node.js |
| `@lbdistrictscouts/survey-engine/schemas/*` | `survey.v1.json`, `compiled-survey.v1.json`, `settings.v1.json` | |

The JSON Schemas are generated from the zod definitions with `yarn schemas`, and a test fails if they drift.

## Commands

```bash
corepack yarn workspace @lbdistrictscouts/survey-engine build
corepack yarn workspace @lbdistrictscouts/survey-engine test
corepack yarn workspace @lbdistrictscouts/survey-engine test:coverage   # 100% lines and branches
corepack yarn workspace @lbdistrictscouts/survey-engine test:mutation   # at least 90%
```

The survey format and its rules are described in DistrictSurvey's `docs/survey-authoring.md`.
