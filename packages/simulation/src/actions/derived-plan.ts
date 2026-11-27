import {
  actionLevel, isUrbanResident, type ActionRequest, type Citizen, type Tick, type WorldState,
} from '@blackwater/core';

const DAY_MINUTES = 1440;

export interface ScheduledActionInputs {
  readonly actorId: string;
  readonly workplaceId: string;
  readonly firstShiftAt: Tick;
  readonly shiftDuration: number;
  readonly depth: number;
}

export interface ScheduledWorkRequest extends Readonly<ActionRequest> {
  readonly type: 'work';
  readonly targetId: string;
  readonly earliestStart: Tick;
  readonly deadline: Tick;
}

function residentJob(world: WorldState, citizen: Citizen) {
  return citizen.alive && isUrbanResident(world, citizen.id) ? world.life?.jobs[citizen.id] : undefined;
}

function shiftAtOrBefore(at: Tick, startMinute: number): Tick {
  return Math.floor((at - startMinute) / DAY_MINUTES) * DAY_MINUTES + startMinute;
}

/** The plan copies recurring employment time windows, without predicting fitness,
 * route, stock, weather or the outcome of any activity. */
export function scheduledActionInputs(world: WorldState, citizen: Citizen, depth: number): ScheduledActionInputs | undefined {
  if (!Number.isInteger(depth) || depth < 1 || depth > 5) throw new RangeError('Action planning depth must be an integer from 1 to 5.');
  const job = residentJob(world, citizen);
  if (!job) return undefined;

  const shiftDuration = (job.endMinute - job.startMinute + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
  const mostRecentShift = shiftAtOrBefore(world.time, job.startMinute);
  const applicableShift = world.time < mostRecentShift + shiftDuration ? mostRecentShift : mostRecentShift + DAY_MINUTES;
  // Align the cache window once for the whole plan rather than sliding it by
  // one shift at a time. Every depth contains the same applicable occurrence.
  const block = Math.floor((applicableShift - job.startMinute) / (DAY_MINUTES * depth));
  return { actorId: citizen.id, workplaceId: job.workplaceId, firstShiftAt: block * DAY_MINUTES * depth + job.startMinute, shiftDuration, depth };
}

export function scheduledActionKey(input: ScheduledActionInputs): string {
  return JSON.stringify(['work-shifts-v1', input.actorId, input.workplaceId, input.firstShiftAt, input.shiftDuration, input.depth]);
}

export function planScheduledActions(input: ScheduledActionInputs): readonly ScheduledWorkRequest[] {
  const requests: ScheduledWorkRequest[] = [];
  for (let offset = 0; offset < input.depth; offset++) {
    const startAt = input.firstShiftAt + offset * DAY_MINUTES;
    const deadline = startAt + input.shiftDuration - 1;
    if (deadline < 0) continue;
    requests.push({
      actorId: input.actorId, type: 'work', source: 'routine', targetId: input.workplaceId,
      earliestStart: Math.max(0, startAt), deadline, interruptPolicy: 'none', priorityTier: actionLevel('work'), utilityScore: 100,
    });
  }
  return requests;
}

export function currentScheduledAction(plan: readonly ActionRequest[], at: Tick): ScheduledWorkRequest | undefined {
  return plan.find((request): request is ScheduledWorkRequest => request.type === 'work' && request.targetId !== undefined
    && request.earliestStart !== undefined && request.earliestStart <= at && request.deadline !== undefined && at <= request.deadline);
}

/** Recheck the selected window against the actual contract before admitting it.
 * A valid cache envelope can still contain a mistake made by its producer. */
export function matchesScheduledWindow(input: ScheduledActionInputs, request: ScheduledWorkRequest | undefined, at: Tick): boolean {
  const offset = Math.floor((at - input.firstShiftAt) / DAY_MINUTES);
  const start = input.firstShiftAt + offset * DAY_MINUTES;
  const deadline = start + input.shiftDuration - 1;
  if (offset < 0 || offset >= input.depth || at > deadline) return request === undefined;
  return request?.actorId === input.actorId && request.targetId === input.workplaceId
    && request.earliestStart === Math.max(0, start) && request.deadline === deadline;
}

/** The logical scheduler can wake for the next shift without consulting any cache. */
export function nextScheduledActionAt(world: WorldState, citizen: Citizen): Tick | undefined {
  const job = residentJob(world, citizen);
  return job === undefined ? undefined : shiftAtOrBefore(world.time, job.startMinute) + DAY_MINUTES;
}
