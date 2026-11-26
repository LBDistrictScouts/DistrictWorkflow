// Mutation tests for the survey engine. The design requires a mutation score of at least 90%.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'yarn',
  testRunner: 'command',
  commandRunner: { command: 'node --import tsx --test tests/*.test.ts' },
  mutate: ['src/**/*.ts', '!src/index.ts', '!src/compiler.ts', '!src/validator.ts', '!src/types.ts'],
  coverageAnalysis: 'off',
  concurrency: 4,
  thresholds: { high: 95, low: 90, break: 90 },
  reporters: ['clear-text', 'progress', 'html'],
  htmlReporter: { fileName: 'coverage/mutation/index.html' },
  tempDirName: 'coverage/.stryker-tmp',
};
