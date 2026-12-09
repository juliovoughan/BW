import { isInTransit, requestAction, selectAction, transitionAction, type ActionRequest, type ActionQueue, type LifeResult, type WorldCommand, type WorldState } from '@blackwater/core';
import type { EngineContext } from '../context';

export function admitDeliberate(world: WorldState, request: ActionRequest) {
  const actor = request.actorId === world.player.id ? world.player : world.citizens[request.actorId];
  if (!actor || world.life?.activeActions[actor.id] || isInTransit(world, actor.id)
    || actor.actionQueue?.intents.some(intent => intent.state === 'active')) return undefined;
  const admitted = requestAction(actor.actionQueue, request, world.time, world);
  if (!admitted.intent || selectAction(admitted.queue, world.time)?.id !== admitted.intent.id) return undefined;
  const intentId = admitted.intent.id;
  const start = (endsAt?: number): ActionQueue => transitionAction(admitted.queue, intentId,
    { state: 'active', ...(endsAt === undefined ? {} : { endsAt }) }, world.time);
  const command = (queue: ActionQueue): Extract<WorldCommand, { type: 'action.queue' }> => ({ type: 'action.queue', actorId: actor.id, queue });
  return { intentId, start, command, complete: () => command(transitionAction(start(), intentId, { state: 'completed' }, world.time)) };
}

/** Execute an instantaneous interaction only when all participants can admit it.
 * Queue transitions and domain effects share one resolver proposal. */
export function commitDeliberate(ctx: EngineContext, id: string, priority: number,
  requests: readonly ActionRequest[], effects: WorldCommand[]): LifeResult {
  const { world, resolver } = ctx;
  const queues: WorldCommand[] = [];
  for (const request of requests) {
    const admitted = admitDeliberate(world, request);
    if (!admitted) return { ok: false, reason: 'Another eligible action owns this participant’s queue.' };
    queues.push(admitted.complete());
  }
  const result = resolver.resolve([{ id, source: requests[0]!.source, priority, commands: [...effects, ...queues] }]);
  return result.rejected.length ? { ok: false, reason: result.rejected[0]!.reason } : { ok: true };
}
