import type { ActionRequest } from '@blackwater/core';

export interface SubmittedAction {
  intentId?: string;
  outcome: 'created' | 'deduplicated' | 'full' | 'rejected';
}

/** Planners have access to submission, never to the physical executor. */
export interface ActorActionRequests {
  request(input: ActionRequest): SubmittedAction;
}
