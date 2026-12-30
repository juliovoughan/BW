/**
 * 17.2: definition of the opt-in "Leve" preset (kept apart from the shared preset registry).
 *
 * Leve keeps the Equilibrado fidelity (phase13 and every opt-in subsystem: water, health/care-related
 * state, economy, ...) and only coarsens the level of detail of NPCs far from the player, through the
 * brain distances the engine already persists in `simulationConfig.brainDistances`:
 *   individual (full brain) within 350 instead of 600, batch within 1300 instead of 2000, simple beyond,
 *   hysteresis unchanged at 80. Both validators accept it (batch > individual, hysteresis < (batch - individual) / 2).
 * Nothing is switched off and nothing is promised faster: it trades far-NPC detail for less simulation work.
 */
import type { BrainDistances } from './population/brains';

export const LEVE_PRESET_ID = 'leve';
export const LEVE_BRAIN_DISTANCES: Readonly<BrainDistances> = Object.freeze({ individual: 350, batch: 1300, hysteresis: 80 });
