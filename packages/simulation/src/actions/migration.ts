import { actionLevel, requestAction, transitionAction, type ActionQueue, type ActionRequest, type Activity, type WorldState } from '@blackwater/core';

const routineType = {
  walking: 'travel', working: 'work', sleeping: 'rest', eating: 'eat', socializing: 'socialize', sheltering: 'shelter',
} as const satisfies Partial<Record<Activity['kind'], ActionRequest['type']>>;

/** Translate only canonical, already committed work. Personal goals retain
 * their existing cursor and submit through the queue when next eligible. */
export function migrateActionQueues(world: WorldState): void {
  for (const citizen of Object.values(world.citizens)) {
    if (!citizen.alive || citizen.actionQueue) continue;
    let queue: ActionQueue | undefined;
    const actorId = citizen.id, activity = citizen.activity, object = world.life?.activeActions[actorId];
    const journey = world.mobility?.journeys[actorId];
    const type = object ? 'use-object' : activity.kind === 'idle' ? undefined : routineType[activity.kind];
    if (type && (object?.endsAt ?? activity.until) >= world.time) {
      const startedAt = object?.startedAt ?? (type === 'travel' && journey?.status === 'in-transit' ? journey.startedAt : activity.startedAt);
      const targetId = object?.objectId ?? activity.targetId;
      const priorityTier = type === 'use-object' ? object ? actionLevel(object.kind) : 4 : actionLevel(type);
      const request = requestAction(queue, { actorId, type, source: 'system', priorityTier, utilityScore: 0,
        ...(targetId ? { targetId } : {}), ...(object ? { affordanceId: object.affordanceId } : {}),
        ...(activity.destination ? { destination: activity.destination } : {}), interruptPolicy: 'none' }, startedAt);
      queue = transitionAction(request.queue, request.intent!.id, { state: 'active', endsAt: object?.endsAt ?? activity.until }, startedAt);
    }
    const previous = citizen.foodPurchaseRetry;
    if (previous) {
      const request = requestAction(queue, { actorId, type: 'buy-food', source: 'pns', targetId: previous.marketId,
        priorityTier: previous.level, utilityScore: previous.priority === 'CRITICAL' ? 150 : 110 }, previous.failedAt);
      queue = transitionAction(request.queue, request.intent!.id, { state: 'suspended', attempted: true,
        suspension: { reason: previous.reason, retryAt: previous.retryAt, evidenceAfter: previous.failedAt,
          dependencies: [{ kind: previous.reason === 'SHOP_CLOSED' ? 'market-open' : 'market-stock', targetId: previous.marketId }] } }, previous.failedAt);
      delete citizen.foodPurchaseRetry;
    }
    if (queue) citizen.actionQueue = queue;
  }
}
