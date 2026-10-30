import { z } from 'zod';
import type { ObjectDefinition, UsableObject, WorldState } from '@blackwater/core';
import rawDefinitions from './definitions.json';

const needDelta = z.number().finite().min(-100).max(100);
export const objectDefinitionSchema = z.strictObject({
  id: z.string().min(1), name: z.string().min(1),
  actions: z.array(z.strictObject({
    id: z.string().min(1), label: z.string().min(1), kind: z.enum(['eat', 'rest', 'wash', 'read', 'work']),
    durationMinutes: z.number().int().positive().max(1440),
    needDeltas: z.strictObject({ hunger: needDelta.optional(), energy: needDelta.optional(), social: needDelta.optional(), safety: needDelta.optional() }),
    goodsCost: z.record(z.string().min(1), z.number().int().positive()), feeCents: z.number().int().nonnegative(), ownerOnly: z.boolean(),
  })).min(1),
});
export const objectDefinitions: ObjectDefinition[] = z.array(objectDefinitionSchema).parse(rawDefinitions);

/** Bootstrap only; offsets represent fixtures at entrances until detailed interiors exist. */
export function initializeObjects(world: WorldState): void {
  const life = world.life;
  if (!life) throw new Error('Initialize life state before objects.');
  for (const definition of objectDefinitions) life.objectDefinitions[definition.id] ??= structuredClone(definition);
  const add = (object: UsableObject): void => { life.objects[object.id] ??= object; };
  for (const building of Object.values(world.buildings)) {
    const kinds = building.kind === 'home' ? ['bed', 'fridge', 'sink', 'bookshelf'] : ['workstation'];
    for (const [i, kind] of kinds.entries()) add({
      id: `object:${building.id}:${kind}`, definitionId: kind, name: `${life.objectDefinitions[kind]!.name} · ${building.name}`,
      buildingId: building.id, condition: 1,
      ...(kind === 'bed' ? { ownerId: world.life!.profiles[world.player.id]?.homeId === building.id ? world.player.id : building.residents[0] } : {}),
      position: { ...building.position, x: building.position.x + (i - (kinds.length - 1) / 2) * 8, y: building.position.y + building.height / 2 + 14 },
    });
  }
  for (const [i, kind] of ['bench', 'fridge', 'sink', 'bookshelf'].entries()) add({
    id: `object:public:${kind}`, definitionId: kind, name: `${life.objectDefinitions[kind]!.name} público`, condition: 1,
    position: { x: 480 + i * 22, y: 550, regionId: 'coast' },
  });
}
