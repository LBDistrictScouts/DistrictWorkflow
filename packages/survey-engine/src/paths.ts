import { matchesCondition, visibleOptions } from './evaluate.js';
import type { CompiledSurvey, QuestionPath } from './types.js';
import { isQuestion, systemTags } from './types.js';

export type PathEnumeration = {
  paths: QuestionPath[];
  // Questions and panels that appear on at least one path.
  reached: Set<string>;
  // True when enumeration stopped because the survey has more paths than its limit.
  overflow: boolean;
};

type State = { tags: Set<string>; questions: string[] };

// A multiple-choice question with more tag-setting options than this would need too many branches.
const maxBranchingOptions = 12;

function keyOf(state: State): string {
  return `${[...state.tags].sort().join(',')}|${state.questions.join(',')}`;
}

function subsets<T>(items: T[]): T[][] {
  const all: T[][] = [[]];

  for (const item of items) all.push(...all.map((subset) => [...subset, item]));

  return all;
}

/**
 * Lists every distinct question path by trying each combination of tag-setting answers.
 * Answers that set no tags never change routing, so they share one branch.
 */
export function enumeratePaths(survey: CompiledSurvey): PathEnumeration {
  let states: State[] = systemTags.map((tag) => ({ tags: new Set([tag]), questions: [] }));
  const reached = new Set<string>();
  const limit = survey.limits.maxPaths;

  for (const block of survey.blocks) {
    for (const item of block.items) {
      const next = new Map<string, State>();

      for (const state of states) {
        if (!matchesCondition(item.showIf, state.tags)) {
          next.set(keyOf(state), state);
          continue;
        }

        reached.add(item.id);

        if (!isQuestion(item)) {
          next.set(keyOf(state), state);
          continue;
        }

        const questions = [...state.questions, item.id];
        const options = visibleOptions(item, state.tags);
        const tagging = options.filter((option) => option.sets.length > 0);
        const hasPlainOption = tagging.length < options.length;
        let choices: string[][];

        if (item.type === 'single') {
          choices = tagging.map((option) => option.sets);

          if (hasPlainOption || !item.required || tagging.length === 0) choices.push([]);
        } else if (item.type === 'multiple') {
          if (tagging.length > maxBranchingOptions) return { paths: [], reached, overflow: true };
          choices = subsets(tagging).filter((subset) => subset.length > 0 || hasPlainOption || !item.required).map((subset) => subset.flatMap((option) => option.sets));

          if (choices.length === 0) choices.push([]);
        } else {
          choices = [[]];
        }

        for (const sets of choices) {
          const branch = { tags: new Set([...state.tags, ...sets]), questions };
          next.set(keyOf(branch), branch);
        }
      }

      if (next.size > limit) return { paths: [], reached, overflow: true };
      states = [...next.values()];
    }
  }

  return {
    paths: states.map((state) => ({ tags: [...state.tags].sort(), questions: state.questions })),
    reached,
    overflow: false,
  };
}
