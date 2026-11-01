import type { EventBus, RandomStreams, StateResolver, WorldEventMap, WorldScheduler, WorldState } from '@blackwater/core';
import type { UrbanContextIndex } from './context/urban-index';

/** Engines receive only simulation services; no graphics or browser objects cross this boundary. */
export interface EngineContext {
  world: WorldState;
  urban?: UrbanContextIndex;
  rng: RandomStreams;
  resolver: StateResolver;
  scheduler: WorldScheduler;
  bus: EventBus<WorldEventMap>;
}
