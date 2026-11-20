import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';

/** Count evaluations in a headless diagnostic. Counts include repeated calls
 * and resolver revalidation. The Inspector never writes to the simulation. */
export async function startTravelCoverage(): Promise<() => Promise<Record<string, number>>> {
  const session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

  return async () => {
    try {
      const { result } = await session.post('Profiler.takePreciseCoverage');
      const coverage = (file: string) => result.find(script => script.url.endsWith(file));
      const mobility = coverage('/packages/core/src/mobility/routes.ts');
      const provisions = coverage('/packages/simulation/src/food/provisioning.ts');
      const recovery = coverage('/packages/core/src/recovery/planning.ts');
      const purchases = coverage('/packages/simulation/src/economy/planning.ts');
      const consolidation = coverage('/packages/simulation/src/food/trips.ts');
      const phases = coverage('/packages/simulation/src/food/strategy.ts');
      const calls = (script: typeof mobility, name: string) =>
        script?.functions.filter(fn => fn.functionName === name).reduce((sum, fn) => sum + fn.ranges[0]!.count, 0) ?? 0;

      let personPlansReturningCandidate = 0;
      const plan = mobility?.functions.find(fn => fn.functionName === 'planJourney');
      if (mobility && plan && plan.ranges[0]!.count > 0) {
        await session.post('Debugger.enable');
        const { scriptSource } = await session.post('Debugger.getScriptSource', { scriptId: mobility.scriptId });
        assert(scriptSource);
        const outer = plan.ranges[0]!;
        const source = scriptSource.slice(outer.startOffset, outer.endOffset);
        const resultMarker = /return\s*\{\s*ok:\s*true,\s*journey\s*,/.exec(source);
        assert(resultMarker, 'Cannot identify the successful planJourney result in generated source');
        const at = outer.startOffset + resultMarker.index;
        const containing = plan.ranges.filter(range => range.startOffset <= at && range.endOffset > at);
        assert(containing.length);
        personPlansReturningCandidate = containing.reduce((innermost, range) =>
          range.endOffset - range.startOffset < innermost.endOffset - innermost.startOffset ? range : innermost).count;
      }

      return {
        routeEvaluationsPersonAndCargo: calls(mobility, 'findMobilityRoute'),
        personPlanCallsIncludingRequotes: calls(mobility, 'planJourney'),
        personPlansReturningCandidate,
        provisioningCalls: calls(provisions, 'planProvisioning'),
        marketWindowEvaluations: calls(provisions, 'visitWindow'),
        recoveryOptionNodeVisits: calls(recovery, 'visit'),
        purchasePlanCalls: calls(purchases, 'planPurchase'),
        consolidatedStopPlanCalls: calls(consolidation, 'planFoodTripStop'),
        strategyPlanCalls: calls(phases, 'planFoodStrategy'),
      };
    } finally {
      await session.post('Profiler.stopPreciseCoverage').finally(() => session.disconnect());
    }
  };
}
