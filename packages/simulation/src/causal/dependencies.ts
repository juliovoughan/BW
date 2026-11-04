import type { ComputationalDependency } from '../../../core/src/computational-cache/types';

/** A physical conflict blocks execution without rewriting an agent's beliefs. */
export interface CausalDependencyValidation {
  intentionValid: boolean;
  executionReady: boolean;
  cognitiveConflicts: ComputationalDependency[];
  physicalConflicts: ComputationalDependency[];
  derivedConflicts: ComputationalDependency[];
}

export function validateCausalDependencies(
  dependencies: readonly ComputationalDependency[],
  version: (dependency: ComputationalDependency) => string | undefined,
): CausalDependencyValidation {
  const cognitiveConflicts: ComputationalDependency[] = [], physicalConflicts: ComputationalDependency[] = [], derivedConflicts: ComputationalDependency[] = [];
  for (const dependency of dependencies) {
    if (version(dependency) === dependency.version) continue;
    const destination = dependency.kind === 'cognitive' ? cognitiveConflicts : dependency.kind === 'physical' ? physicalConflicts : derivedConflicts;
    destination.push({ ...dependency });
  }
  return { intentionValid: cognitiveConflicts.length === 0 && derivedConflicts.length === 0,
    executionReady: cognitiveConflicts.length === 0 && derivedConflicts.length === 0 && physicalConflicts.length === 0,
    cognitiveConflicts, physicalConflicts, derivedConflicts };
}
