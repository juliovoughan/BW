import type { Simulation } from '@blackwater/simulation';
import type { FactClaim, InformationSource, SocialContact } from '../../../packages/core/src/society/model';
import type { PersonalGoal } from '../../../packages/core/src/autonomy/model';

export const SOCIAL_PAGE_SIZE = 5;
const escape = (value: unknown): string => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const number = (value: number): string => Number.isInteger(value) ? String(value) : value.toFixed(2);
const when = (at: number | undefined): string => at === undefined ? 'Sem atualização pendente' : `min ${at}`;

/** This view only queries detached diagnostics and persistent state. It never issues commands. */
export function renderSocialInspector(simulation: Simulation, actorId: string, requestedOffset = 0): string {
  const world = simulation.world;
  if (!world.society || !simulation.social) return '<p class="muted">A extensão social não está ativa neste mundo.</p>';
  const offset = Math.max(0, Math.floor(requestedOffset / SOCIAL_PAGE_SIZE) * SOCIAL_PAGE_SIZE);
  const social = simulation.social.inspect(actorId, { offset, limit: SOCIAL_PAGE_SIZE });
  const autonomy = simulation.autonomy?.inspect(actorId);
  const profile = simulation.population.profiling.snapshot(actorId);
  const cost = profile.actors[actorId];
  const name = (id: string): string => world.citizens[id]?.name ?? (id === world.player.id ? world.player.name : world.buildings[id]?.name ?? id);
  const source = (value: InformationSource): string => `${({ witness: 'testemunha', institution: 'instituição', person: 'outra pessoa', legacy: 'registo antigo' })[value.kind]}${value.id ? ` · ${name(value.id)}` : ''}`;
  const claim = (value: FactClaim): string => {
    switch (value.type) {
      case 'training-advice': return `${name(value.workplaceId)} · aprender ${value.skillId} através de prática profissional paga`;
      case 'job-requirement': return `${name(value.workplaceId)} · ${value.roleId} exige ${value.skillId} nível ${value.minimumLevel}`;
      case 'encounter': return `${name(value.a)} e ${name(value.b)} · ${value.kind}`;
      case 'incident': return `${name(value.subjectId)} · ${value.label}`;
    }
  };
  const contacts = social.contacts;
  const goal = autonomy?.currentGoal ?? Object.values(autonomy?.goals ?? {}).reduce<PersonalGoal | undefined>((latest, candidate) => !latest || candidate.updatedAt > latest.updatedAt ? candidate : latest, undefined);
  const contactHTML = (contact: SocialContact): string => `<article data-social-contact="${escape(contact.actorId)}" style="border-bottom:1px solid #ffffff12;padding:8px 0">
    ${world.citizens[contact.actorId] ? `<button class="simple-row" data-action="select-citizen" data-id="${escape(contact.actorId)}">${escape(name(contact.actorId))}<span>↗</span></button>` : `<p class="detail-note"><strong>${escape(name(contact.actorId))}</strong></p>`}
    <p class="detail-note">Familiaridade ${number(contact.familiarity)} · afinidade ${number(contact.affinity)} · confiança ${number(contact.trust)}<br />Respeito ${number(contact.respect)} · amizade ${number(contact.friendship)} · rivalidade ${number(contact.rivalry)}<br />Proximidade emocional ${number(contact.emotionalCloseness)} · ${when(contact.lastInteraction)}</p>
    <details><summary class="fine-print">Interações relevantes (${contact.history.length})</summary>${contact.history.slice(-4).reverse().map(event => `<p class="memory"><small>${when(event.at)} · ${escape(event.kind)}</small>Afinidade ${event.affinityDelta >= 0 ? '+' : ''}${number(event.affinityDelta)} · confiança ${event.trustDelta >= 0 ? '+' : ''}${number(event.trustDelta)}${event.factId ? `<br />${escape(event.factId)}` : ''}</p>`).join('') || '<p class="muted">Sem interações guardadas.</p>'}</details>
  </article>`;
  const known = social.knowledge.slice(0, 8), beliefs = social.beliefs.slice(0, 8);
  return `<section class="social-ai-inspector" data-actor="${escape(actorId)}" data-offset="${offset}" data-total-contacts="${social.totalContacts}" style="overflow-wrap:anywhere;min-width:0">
    <div class="section-label">SOCIAL &amp; IA · SÓ LEITURA</div>
    <p class="fine-print">ID ${escape(actorId)} · posição ${number(world.citizens[actorId]?.position.x ?? world.player.position.x)}, ${number(world.citizens[actorId]?.position.y ?? world.player.position.y)} m · ${escape(world.citizens[actorId]?.position.regionId ?? world.player.position.regionId)}</p>
    <details open data-inspector-section="intelligence"><summary class="detail-note">Objetivos e decisões</summary>
      ${goal ? renderGoal(goal, name) : '<p class="muted">Sem objetivo autónomo ativo.</p>'}
      ${autonomy?.lastDecision ? `<p class="memory" data-last-ai-decision><small>Última decisão · ${when(autonomy.lastDecision.at)}</small>${escape(autonomy.lastDecision.reason)}<br />${escape(autonomy.lastDecision.action ?? 'Reavaliar')} · utilidade ${number(autonomy.lastDecision.utility)} · ${escape(autonomy.lastDecision.outcome)}</p>` : '<p class="muted">Ainda sem decisão autónoma registada.</p>'}
      <p class="fine-print">Próximo plano: ${when(autonomy?.scheduledAt)}<br />Próximo encontro: ${when(social.nextUpdateAt)}<br />Próxima rotina: ${when(world.citizens[actorId]?.nextDecisionAt)}</p>
      ${social.lastDecision ? `<p class="detail-note">Última escolha social: ${escape(social.lastDecision.reason)} · ${escape(name(social.lastDecision.targetId))} · ${when(social.lastDecision.at)}</p>` : ''}
    </details>
    <details open data-inspector-section="contacts"><summary class="detail-note">Contactos conhecidos (${social.totalContacts})</summary>
      <p class="fine-print">Valores direcionais: ${escape(name(actorId))} → contacto. A avaliação da outra pessoa pode ser diferente.</p>
      ${contacts.length ? renderGraph(actorId, contacts, name) : ''}
      <div data-social-contacts>${contacts.map(contactHTML).join('') || '<p class="muted">Ainda sem contactos registados.</p>'}</div>
      <div class="two-buttons" style="margin-top:10px"><button data-action="social-page" data-offset="${Math.max(0, offset - SOCIAL_PAGE_SIZE)}" ${offset === 0 ? 'disabled' : ''}>Anteriores</button><button data-action="social-page" data-offset="${offset + SOCIAL_PAGE_SIZE}" ${offset + contacts.length >= social.totalContacts ? 'disabled' : ''}>Seguintes</button></div>
      <p class="fine-print" data-social-page-label>${social.totalContacts ? `${offset + 1}–${offset + contacts.length} de ${social.totalContacts}` : '0 contactos'} · máximo ${SOCIAL_PAGE_SIZE} por página</p>
    </details>
    <details data-inspector-section="bonds"><summary class="detail-note">Família e vínculos formais (${social.bonds.length})</summary>
      ${social.bonds.map(bond => `<p class="detail-note">${escape(bond.kind === 'siblings' ? 'Irmãos' : 'Casamento')} · ${escape(name(bond.a))} / ${escape(name(bond.b))}<br /><small>${when(bond.establishedAt)}</small></p>`).join('') || '<p class="muted">Sem vínculo familiar ou casamento formal registado.</p>'}
    </details>
    <details open data-inspector-section="knowledge"><summary class="detail-note">Informação recebida e crenças</summary>
      <p class="fine-print">Conhecer um relato não o torna verdadeiro. As afirmações abaixo pertencem a esta pessoa; a verdade do mundo continua num registo separado.</p>
      <div data-known-facts>${known.map(fact => `<p class="memory" data-known-fact="${escape(fact.factId)}"><small>${escape(source(fact.source))} · certeza ${Math.round(fact.certainty * 100)}% · ${fact.hops} transmissões</small>${escape(claim(fact.receivedClaim))}<br /><small>${escape(fact.factId)} · recebido ${when(fact.learnedAt)}</small></p>`).join('') || '<p class="muted">Sem factos recebidos por um mecanismo válido.</p>'}</div>
      <div data-character-beliefs>${beliefs.map(belief => `<p class="detail-note" data-belief="${escape(belief.factId)}">Acredita: ${escape(claim(belief.claim))}<br /><small>${escape(source(belief.source))} · confiança ${Math.round(belief.confidence * 100)}% · ${when(belief.updatedAt)}</small></p>`).join('') || '<p class="muted">Sem crenças adicionais.</p>'}</div>
      <p class="fine-print">${social.knowledge.filter(fact => fact.source.kind === 'person').length} rumores recebidos · ${social.knowledge.length} informações · ${social.beliefs.length} crenças. Mostradas até oito de cada.</p>
    </details>
    <details data-inspector-section="memories"><summary class="detail-note">Memórias estruturadas (${social.memories.length})</summary>
      ${social.memories.slice(-8).reverse().map(memory => `<p class="memory"><small>${when(memory.at)} · importância ${Math.round(memory.importance * 100)}%${memory.protected ? ' · preservada' : ''}</small>${escape(memory.kind)} · ${memory.actorIds.map(id => escape(name(id))).join(', ')}${memory.factId ? `<br /><small>${escape(memory.factId)}</small>` : ''}</p>`).join('') || '<p class="muted">Sem experiências sociais estruturadas.</p>'}
    </details>
    <details data-inspector-section="performance"><summary class="detail-note">Desempenho e atualizações</summary>
      <p class="detail-note">Atualizações sociais ${social.updates}${autonomy ? `<br />Atualizações de objetivos ${autonomy.updates} · acontecimentos ${autonomy.events} · mudanças de cérebro ${autonomy.brainTransitions}` : ''}</p>
      ${profile.enabled ? `<p class="detail-note">${cost ? `Última atualização ${cost.lastMs.toFixed(3)} ms · máximo ${cost.maxMs.toFixed(3)} ms<br />${cost.decisions} decisões · ${cost.updates} atualizações medidas · ${cost.transitions} transições` : 'Ainda sem decisões medidas deste cidadão.'}</p>` : '<p class="fine-print">Profiling populacional desligado nesta sessão; nenhum tempo foi inventado.</p>'}
      ${autonomy?.profile ? `<p class="detail-note">Última avaliação do plano: ${autonomy.profile.decisionMs.toFixed(3)} ms nesta sessão.</p>` : ''}
    </details>
  </section>`;
}

function renderGoal(goal: PersonalGoal, name: (id: string) => string): string {
  return `<p class="detail-note" data-current-personal-goal="${escape(goal.id)}">${escape(goal.kind)} · ${escape(goal.status)}<br />Prioridade ${number(goal.priority)} · utilidade ${number(goal.utility)} · progresso ${Math.round(goal.progress * 100)}%<br />${escape(goal.reason)}</p>
    ${goal.requirements.length ? `<p class="fine-print">Requisitos: ${goal.requirements.map(requirement => `${escape(requirement.kind)} ${escape(requirement.id)} ≥ ${number(requirement.minimum)}`).join(' · ')}</p>` : ''}
    <ol class="detail-note" data-planned-actions style="padding-left:17px">${goal.plan.slice(0, 4).map((action, index) => `<li data-plan-action="${escape(action.id)}">${index === goal.step ? '→ ' : ''}${escape(action.kind)}${action.targetId ? ` · ${escape(name(action.targetId))}` : ''}<br /><small>${escape(action.status)} · ${action.estimatedMinutes} min estimados</small></li>`).join('')}</ol>
    ${goal.failureReason ? `<p class="detail-note">Impedimento: ${escape(goal.failureReason)} · nova avaliação ${when(goal.retryAt)}</p>` : ''}`;
}

/** A bounded ego view; this is never a traversal of the entire city graph. */
function renderGraph(actorId: string, contacts: SocialContact[], name: (id: string) => string): string {
  const relevant = contacts.slice(0, 5);
  const points = relevant.map((contact, index) => ({ contact, x: 120 + Math.cos((index / relevant.length) * Math.PI * 2 - Math.PI / 2) * 82, y: 74 + Math.sin((index / relevant.length) * Math.PI * 2 - Math.PI / 2) * 47 }));
  return `<svg viewBox="0 0 240 148" role="img" aria-label="Contactos desta página de ${escape(name(actorId))}" style="display:block;width:100%;height:auto;max-height:160px">
    ${points.map(({ contact, x, y }) => `<line x1="120" y1="74" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" stroke="${contact.affinity < 0 ? '#b48470' : '#748f79'}" stroke-width="${Math.max(1, Math.min(3, contact.familiarity / 30)).toFixed(2)}" />`).join('')}
    <circle cx="120" cy="74" r="10" fill="#bba875" /><text x="120" y="96" text-anchor="middle" font-size="8" fill="#ded8bd">${escape(name(actorId).slice(0, 16))}</text>
    ${points.map(({ contact, x, y }) => `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="6" fill="${contact.affinity < 0 ? '#ac8270' : '#91aa91'}" /><text x="${x.toFixed(2)}" y="${(y - 10).toFixed(2)}" text-anchor="middle" font-size="7" fill="#c5cfbd">${escape(name(contact.actorId).slice(0, 13))}</text>`).join('')}
  </svg>`;
}
