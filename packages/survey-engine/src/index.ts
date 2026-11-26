// Browser-safe entry point: routing and path enumeration only. The compiler and validator use Node.js APIs.
export { defaultAnswers, evaluateSurvey, matchesCondition, visibleOptions, withoutStaleAnswers } from './evaluate.js';

export { enumeratePaths, type PathEnumeration } from './paths.js';

export * from './types.js';
