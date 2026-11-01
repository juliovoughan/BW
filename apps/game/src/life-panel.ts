import type { ObjectAffordance, WorldState } from '@blackwater/core';
import { creationCatalog, type CreationOptions } from '@blackwater/simulation';
import { renderDevelopment } from './development-panel';

const escape = (value: unknown): string => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const money = (cents: number) => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'USD' }).format(cents / 100);

/** A debug surface over engine state and commands, deliberately independent of the final game menus. */
export function renderLifePanel(world: WorldState, available: (objectId: string) => ObjectAffordance[]): string {
  const life = world.life;
  if (!life) return '<p class="muted">Este save não contém a extensão de vida.</p>';
  const player = world.player;
  const profile = life.profiles[player.id];
  const action = life.activeActions[player.id];
  const job = life.jobs[player.id];
  const distance = (position: { x: number; y: number }) => Math.hypot(position.x - player.position.x, position.y - player.position.y);
  const objects = Object.values(life.objects).sort((a, b) => distance(a.position) - distance(b.position)).slice(0, 10);
  const markets = Object.values(life.markets).sort((a, b) => distance(world.buildings[a.buildingId]!.position) - distance(world.buildings[b.buildingId]!.position)).slice(0, 2);
  return `<span class="eyebrow">BANCADA DE TESTES DA ENGINE</span>
    <p class="panel-intro">Ações reais, inventário finito e tempo lógico. Esta bancada não representa o menu final do jogo.</p>
    <h3>${escape(player.name)}</h3><p>${player.age} anos · ${escape(profile?.scenarioId ?? profile?.challengeId ?? 'legado')}</p>
    <dl><dt>Fome / energia</dt><dd>${Math.round(player.needs.hunger)} / ${Math.round(player.needs.energy)}</dd><dt>Traços</dt><dd>${profile?.traits.map(t => `${escape(t.id)} (${escape(t.source)})`).join(', ') || '—'}</dd><dt>Moradia</dt><dd>${escape(profile?.homeId ? world.buildings[profile.homeId]?.name : 'Sem residência')}</dd></dl>
    ${renderDevelopment(world, player.id)}
    <div class="section-label">INVENTÁRIO CONSUMÍVEL</div><p class="detail-note">${Object.entries(life.inventories[player.id] ?? {}).map(([id, amount]) => `${escape(life.goods[id]?.name ?? id)}: ${amount}`).join(' · ') || 'Vazio'}</p>
    <div class="section-label">EMPREGO</div><p class="detail-note">${job ? `${escape(world.buildings[job.workplaceId]?.name)} · ${money(job.wageCentsPerMinute * 60)}/h` : 'Sem contrato'}</p>${job ? '<button class="wide-button" data-action="life-quit">Terminar contrato</button>' : ''}
    ${action ? `<p class="detail-note">Ação ${escape(action.kind)} até ao minuto ${action.endsAt}</p><button class="wide-button" data-action="life-cancel">Interromper ação</button>` : ''}
    <div class="section-label">OBJETOS · ALCANCE 35 M</div>
    ${objects.map(object => {
      const actions = available(object.id);
      return `<div class="life-object" data-object="${escape(object.id)}"><strong>${escape(object.name)}</strong><small>${Math.round(distance(object.position))} m${object.reservedBy ? ` · reservado por ${escape(object.reservedBy)}` : ''}</small><div class="life-buttons"><button data-action="life-approach-object" data-id="${escape(object.id)}">Aproximar</button>${actions.map(a => `<button data-action="life-use" data-object="${escape(object.id)}" data-affordance="${escape(a.id)}">${escape(a.label)} · ${a.durationMinutes} min</button>`).join('') || '<span class="muted">Fora do alcance ou indisponível</span>'}</div></div>`;
    }).join('')}
    <div class="section-label">COMÉRCIO / VAGAS</div>
    ${markets.map(market => {
      const building = world.buildings[market.buildingId]!;
      return `<div class="life-object"><strong>${escape(building.name)}</strong><small>${Math.round(distance(building.position))} m · ${Math.floor(market.opensAt / 60)}h–${Math.floor(market.closesAt / 60)}h</small><div class="life-buttons"><button data-action="life-approach-market" data-id="${escape(building.id)}">Aproximar</button><button data-action="life-apply" data-id="${escape(building.id)}">Vaga inicial</button><button data-action="life-apply" data-id="${escape(building.id)}" data-role="qualified-service">Vaga qualificada · serviço nível 2</button>${Object.entries(market.prices).map(([good, price]) => `<button data-action="life-buy" data-market="${escape(building.id)}" data-good="${escape(good)}">${escape(life.goods[good]?.name ?? good)} · ${money(price)} (${life.inventories[building.id]?.[good] ?? 0})</button>`).join('')}</div></div>`;
    }).join('')}
    <div class="section-label">DESPESAS RECORRENTES</div>${Object.values(life.expenses).filter(expense => expense.actorId === player.id).map(expense => `<p class="detail-note">${escape(expense.id)} · ${money(expense.amountCents)} · dívida ${money(expense.arrearsCents)}</p>`).join('') || '<p class="muted">Sem despesas cadastradas.</p>'}
    ${life.challenge ? `<div class="section-label">DESAFIO ${escape(life.challenge.definitionId)}</div><p class="detail-note">${life.challenge.completedAt === undefined ? 'Em curso' : 'Concluído'} · ${Object.entries(life.challenge.progress).map(([id, value]) => `${escape(id)}: ${value}`).join(' · ')}</p>` : ''}
    <div class="section-label">NOVO MUNDO DE TESTE</div><p class="fine-print">Substitui a sessão atual. Guarda ou exporta antes se a quiseres manter.</p>${renderCreationForm(world)}`;
}

function renderCreationForm(world: WorldState): string {
  const appearance = world.life?.profiles[world.player.id]?.appearance;
  const options = (values: readonly string[], selected?: string) => values.map(value => `<option value="${escape(value)}" ${value === selected ? 'selected' : ''}>${escape(value)}</option>`).join('');
  const color = (value: number | undefined, fallback: number) => `#${(value ?? fallback).toString(16).padStart(6, '0')}`;
  return `<div class="life-form" id="life-creation">
    <details><summary>Personagem livre + cenário</summary>
      <label>Nome<input name="life-name" value="Alex Morgan" maxlength="80" /></label>
      <label>Idade adulta<input name="life-age" type="number" min="18" max="100" value="28" /></label>
      <label>Género<select name="life-gender">${options(['female', 'male', 'nonbinary'], appearance?.gender ?? 'nonbinary')}</select></label>
      <label>Cabelo<select name="life-hair-style">${options(creationCatalog.hairStyles, appearance?.hairStyle)}</select></label>
      <label>Rosto<select name="life-face">${options(creationCatalog.faces, appearance?.face)}</select></label>
      <div class="life-colors"><label>Pele<input name="life-skin" type="color" value="${color(appearance?.skin, 0xd6b08b)}" /></label><label>Cabelo<input name="life-hair" type="color" value="${color(appearance?.hair, 0x423930)}" /></label><label>Roupa<input name="life-shirt" type="color" value="${color(appearance?.shirt, 0x8b9c91)}" /></label></div>
      <label>Cenário<select name="life-scenario">${creationCatalog.scenarios.map(s => `<option value="${escape(s.id)}" ${s.id === 'newcomer' ? 'selected' : ''}>${escape(s.name)}</option>`).join('')}</select></label>
      <label>Um traço extra (opcional)<select name="life-trait"><option value="">Nenhum</option>${creationCatalog.traits.filter(t => creationCatalog.creationTraits.includes(t.id)).map(t => `<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('')}</select></label>
      <button data-action="life-new-custom">Criar mundo com personagem livre</button>
    </details>
    <details><summary>Desafio com personagem pronto</summary>
      <label>Desafio<select name="life-challenge">${creationCatalog.challenges.map(c => `<option value="${escape(c.id)}" ${c.available ? '' : 'disabled'}>${escape(c.name)}${c.available ? '' : ' · indisponível'}</option>`).join('')}</select></label>
      <p class="fine-print">Personagem e traços são definidos pelo desafio. Magia permanece indisponível até existir um sistema funcional.</p>
      <button data-action="life-new-challenge">Criar mundo de desafio</button>
    </details></div>`;
}

export function readCreationForm(host: HTMLElement, challenge = false): CreationOptions {
  const field = (name: string) => host.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="life-${name}"]`)!.value;
  if (challenge) return { mode: 'challenge', challengeId: field('challenge') };
  return {
    mode: 'custom', name: field('name'), age: Number(field('age')), scenarioId: field('scenario'),
    ...(field('trait') ? { extraTraitId: field('trait') } : {}),
    appearance: { gender: field('gender') as 'female' | 'male' | 'nonbinary', hairStyle: field('hair-style'), face: field('face'), skin: Number.parseInt(field('skin').slice(1), 16), hair: Number.parseInt(field('hair').slice(1), 16), shirt: Number.parseInt(field('shirt').slice(1), 16) },
  };
}
