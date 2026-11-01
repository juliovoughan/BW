import { getSkillLevel, settleSkill, xpForLevel, type WorldState } from '@blackwater/core';

const escape = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Pure inspection: displaying a level must never mutate the simulation or its RNG. */
export function renderDevelopment(world: WorldState, actorId: string): string {
  const data = world.life?.development;
  const actor = data?.actors[actorId];
  if (!data || !actor) return '';
  const position = actorId === world.player.id ? world.player.position : world.citizens[actorId]?.position;
  const community = position?.regionId ?? world.player.position.regionId;
  const reputation = data.reputations[community]?.[actorId] ?? {};
  const at = actorId === world.player.id || world.citizens[actorId]?.alive ? world.time : world.archives[actorId]?.diedAt ?? world.time;
  return `<section class="development-inspector" data-actor="${escape(actorId)}">
    <div class="section-label">PERSONALIDADE · INTENSIDADE</div>
    ${Object.values(actor.personality).filter(t => t.active).map(t => `<p class="detail-note">${escape(t.id)} · ${t.intensity}/100 · ${escape(t.source)}</p>`).join('') || '<p class="muted">Sem traços ativos.</p>'}
    <div class="section-label">HABILIDADES · PRÁTICA E DESUSO</div>
    ${Object.values(actor.skills).map(raw => {
      const skill = settleSkill(raw, at), level = getSkillLevel(skill, at);
      return `<p class="detail-note" data-skill="${escape(raw.id)}">${escape(raw.id)} · ${level ? `nível ${level}/10` : 'em aprendizagem'} · ${skill.xp} XP${level < 10 ? ` / ${xpForLevel(level ? level + 1 : 1)}` : ''}<br /><small>Última prática: min ${raw.lastPracticedAt}</small></p>`;
    }).join('') || '<p class="muted">Ainda sem prática registada.</p>'}
    <div class="section-label">REPUTAÇÃO · ${escape(world.regions[community]?.name ?? community)}</div>
    ${Object.values(reputation).map(r => `<p class="detail-note" data-reputation="${escape(r.id)}">${escape(r.id)} · ${r.active ? 'reconhecida' : 'não reconhecida'} · ${r.supportDays} dias de provas</p>`).join('') || '<p class="muted">Sem reputação atribuída nesta comunidade.</p>'}
    <p class="fine-print">A reputação não desaparece por inatividade. Comunidades diferentes podem atribuir avaliações diferentes.</p>
    <div class="section-label">BIOGRAFIA E CONQUISTAS</div>
    <p class="detail-note">${actor.backgrounds.map(escape).join(', ') || 'Sem origem adicional.'}</p>
    <p class="detail-note">${actor.milestones.map(m => escape(m.id)).join(', ') || 'Sem conquistas.'}</p>
    <p class="fine-print">Evidências pendentes: ${data.pending.filter(e => e.actorId === actorId).length}. Registos legados: ${actor.legacyTraits.length}.</p>
  </section>`;
}
