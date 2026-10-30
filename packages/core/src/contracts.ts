import type { Tick } from './model';
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export interface ScheduledTask {
  id: string; kind: string; dueAt: Tick; priority: number; sequence: number; payload: JsonValue;
  dependsOn: string[]; maxInterval: number; estimatedCost: number; lastRunAt?: Tick; scheduledAt?: Tick;
}
export interface ScheduleRequest {
  id: string; kind: string; dueAt: Tick; priority?: number; payload?: JsonValue;
  dependsOn?: string[]; maxInterval?: number; estimatedCost?: number;
}
export interface TaskOutcome { nextAt?: Tick; interrupt?: string }
export type TaskHandler = (task: Readonly<ScheduledTask>) => TaskOutcome | void;
export interface SchedulerSnapshot { now: Tick; sequence: number; tasks: ScheduledTask[]; completed: string[] }
export interface SchedulerMetrics { scheduled: number; executed: number; cancelled: number; rescheduled: number; maxQueue: number; byKind: Record<string, { count: number; totalMs: number; maxMs: number }> }
export interface AdvanceOptions { maxTasks?: number; maxSameTimeTasks?: number; onTime?: (at: Tick) => void; shouldInterrupt?: () => string | undefined }
export interface AdvanceResult { from: Tick; to: Tick; executed: number; interrupted: boolean; reason?: string }
export interface RandomSnapshot { seed: string; streams: Record<string, number> }
