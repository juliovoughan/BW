import type { Citizen, WorldState } from '@blackwater/core';
import { calendarAt, type Simulation } from '@blackwater/simulation';
import { renderDevelopment } from './development-panel';
import { renderLifePanel } from './life-panel';
import { renderSocialInspector } from './social-inspector';

export interface UIActions {
  advance(minutes: number): void; interact(citizenId?: string): void; approach(citizenId: string): void;
  selectCitizen(id: string): void; choose(occurrenceId: string, choiceId: string): void; save(): void; load(): void;
  exportSave(): void; importSave(file: File): void; storm(): void; zoom(delta: number): void; center(): void;
  lifeAction(action: string, button: HTMLButtonElement): void;
}
const escape = (value: unknown): string => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const activityNames: Record<string, string> = { idle: 'a observar', walking: 'em deslocação', working: 'a trabalhar', sleeping: 'a dormir', eating: 'a comer', socializing: 'a conversar', sheltering: 'a procurar abrigo' };
const weatherNames: Record<string, string> = { clear: 'Céu limpo', cloudy: 'Céu nublado', fog: 'Nevoeiro', rain: 'Chuva', snow: 'Neve', storm: 'Tempestade' };
const brainNames: Record<string, string> = { individual: 'A · individual', batch: 'B · coletivo completo', simple: 'C · coletivo simples' };
const seasonNames: Record<string, string> = { spring: 'Primavera', summer: 'Verão', autumn: 'Outono', fall: 'Outono', winter: 'Inverno' };
const money = (cents: number): string => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'USD' }).format(cents / 100);
const timeString = (time: number): string => { const c = calendarAt(time); return `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`; };

export class BayUI {
  private selectedCitizen?: string;
  private selectedBuilding?: string;
  private socialOffset = 0;
  private tab: 'citizen' | 'world' | 'scheduler' | 'life' = 'world';
  private showInspector = !window.matchMedia('(max-width: 760px)').matches;
  private lastRevision = -1;
  private lastTime = -1;
  private lastUpdate = 0;
  private activeOccurrence?: string;
  private dismissed = new Set<string>();
  private toastTimer?: ReturnType<typeof setTimeout>;
  private get simulation(): Simulation { return this.getSimulation(); }

  constructor(private readonly host: HTMLElement, private readonly getSimulation: () => Simulation, private readonly actions: UIActions) {
    this.host.innerHTML = `
      <header class="topbar">
        <div class="brand"><span class="brand-emblem" aria-hidden="true">B<span>W</span></span><div><h1>BLACKWATER <span>BAY</span></h1><p>NEW JERSEY <span>·</span> PROTÓTIPO 0.1</p></div></div>
        <div class="world-clock"><span class="eyebrow" id="date-label">1 SETEMBRO 2026</span><div><strong id="clock-label">07:00</strong><span id="weather-symbol" aria-hidden="true">◌</span><span id="temperature-label">18°</span></div><span id="weather-label">Brisa do Atlântico</span></div>
      </header>
      <div class="location-tag"><span class="live-dot"></span><span id="location-label">RUA COSTEIRA</span><span class="location-divider"></span><span id="time-mode-label">À tua espera</span></div>
      <div class="top-actions"><button data-action="save" title="Guardar no dispositivo">Guardar</button><button data-action="load" title="Carregar o último mundo guardado">Carregar</button><button data-action="inspector" class="icon-button" aria-label="Abrir observatório" title="Observatório [I]">☷</button></div>
      <aside class="inspector" id="inspector" aria-label="Observatório da simulação">
        <div class="panel-heading"><div><span class="eyebrow">MUNDO PERSISTENTE</span><h2>Observatório</h2></div><button data-action="inspector" class="close-button" aria-label="Fechar observatório">×</button></div>
        <div class="panel-tabs" role="tablist"><button data-action="tab-world" role="tab" aria-selected="true">A baía</button><button data-action="tab-citizen" role="tab" aria-selected="false">Cidadão</button><button data-action="tab-scheduler" role="tab" aria-selected="false">Engine</button><button data-action="tab-life" role="tab" aria-selected="false">Vida</button></div>
        <div id="inspector-content" class="panel-content"></div>
      </aside>
      <div class="camera-controls"><button data-action="zoom-in" aria-label="Aproximar câmara">+</button><button data-action="zoom-out" aria-label="Afastar câmara">−</button><button data-action="center" aria-label="Centrar no jogador" title="Centrar no jogador">⌖</button></div>
      <div class="world-note"><span class="small-rule"></span><p>O mundo continua<br /><em>mesmo longe de ti.</em></p><span id="population-label">24 vidas · 5 regiões</span></div>
      <div class="action-dock"><div class="dock-title"><span class="player-dot"></span><strong id="player-name">Visitante</strong><span id="player-money">$ 0,00</span></div><div class="dock-actions"><button data-action="interact" class="primary-action"><span>◇</span> Conversar <kbd>E</kbd></button><button data-action="advance-15">Esperar <b>15 min</b></button><button data-action="advance-60">Observar <b>1 h</b></button><button data-action="advance-480" title="Avança até oito horas, interrompendo em acontecimentos relevantes">Avançar <b>8 h</b></button></div><p id="dock-hint">WASD / setas para caminhar · arrasta para explorar · roda para aproximar</p></div>
      <div class="touch-controls" aria-label="Controlos de movimento"><button data-direction="arrowup" aria-label="Caminhar para cima">↑</button><button data-direction="arrowleft" aria-label="Caminhar para a esquerda">←</button><span></span><button data-direction="arrowright" aria-label="Caminhar para a direita">→</button><button data-direction="arrowdown" aria-label="Caminhar para baixo">↓</button></div>
      <div id="narrative-modal" class="modal-backdrop" hidden><section class="narrative-card" role="dialog" aria-modal="true" aria-labelledby="narrative-title"><div class="eyebrow" id="narrative-category">UM ENCONTRO NA BAÍA</div><h2 id="narrative-title">Uma vida entre outras</h2><p id="narrative-text"></p><div id="narrative-choices"></div><button data-action="dismiss-narrative" class="text-button">Continuar a observar</button><span class="narrative-footnote">As tuas escolhas ficam neste mundo.</span></section></div>
      <input id="save-file" type="file" accept="application/json,.json" hidden />`;
    this.host.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]');
      if (button) this.handleAction(button.dataset.action ?? '', button);
    });
    this.host.querySelector<HTMLInputElement>('#save-file')!.addEventListener('change', event => {
      const input = event.target as HTMLInputElement; const file = input.files?.[0]; if (file) this.actions.importSave(file); input.value = '';
    });
    this.update(true);
  }

  private handleAction(action: string, button: HTMLButtonElement): void {
    if (action.startsWith('life-')) this.actions.lifeAction(action, button);
    else if (action.startsWith('advance-')) this.actions.advance(Number(action.split('-')[1]));
    else if (action === 'save') this.actions.save();
    else if (action === 'load') this.actions.load();
    else if (action === 'export') this.actions.exportSave();
    else if (action === 'import') this.host.querySelector<HTMLInputElement>('#save-file')!.click();
    else if (action === 'storm') this.actions.storm();
    else if (action === 'interact') this.actions.interact(this.selectedCitizen);
    else if (action === 'approach' && this.selectedCitizen) this.actions.approach(this.selectedCitizen);
    else if (action === 'select-citizen' && button.dataset.id) this.actions.selectCitizen(button.dataset.id);
    else if (action === 'social-page') { this.socialOffset = Math.max(0, Number(button.dataset.offset) || 0); this.update(true); }
    else if (action === 'inspector') this.toggleInspector();
    else if (action.startsWith('tab-')) { this.tab = action.substring(4) as typeof this.tab; this.update(true); }
    else if (action === 'zoom-in') this.actions.zoom(0.12);
    else if (action === 'zoom-out') this.actions.zoom(-0.12);
    else if (action === 'center') this.actions.center();
    else if (action === 'choose' && this.activeOccurrence && button.dataset.choice) this.actions.choose(this.activeOccurrence, button.dataset.choice);
    else if (action === 'dismiss-narrative') { if (this.activeOccurrence) this.dismissed.add(this.activeOccurrence); this.activeOccurrence = undefined; this.host.querySelector<HTMLElement>('#narrative-modal')!.hidden = true; }
  }

  selectCitizen(id: string): void { this.socialOffset = 0; this.selectedCitizen = id; this.selectedBuilding = undefined; this.tab = 'citizen'; this.showInspector = true; this.update(true); }
  selectBuilding(id: string): void { this.socialOffset = 0; this.selectedBuilding = id; this.selectedCitizen = undefined; this.tab = 'citizen'; this.showInspector = true; this.update(true); }
  showLife(): void { this.tab = 'life'; this.showInspector = true; this.update(true); }
  toggleInspector(): void { this.showInspector = !this.showInspector; this.update(true); }
  get hasModal(): boolean { return !this.host.querySelector<HTMLElement>('#narrative-modal')!.hidden; }
  get selectedId(): string | undefined { return this.selectedCitizen ?? this.selectedBuilding; }

  showNarrative(occurrenceId: string): void {
    const occurrence = this.simulation.world.narrative.occurrences.find(o => o.id === occurrenceId);
    if (!occurrence) return;
    this.activeOccurrence = occurrenceId;
    const actor = occurrence.actorIds.map(id => this.simulation.world.citizens[id]?.name).find(Boolean);
    this.host.querySelector('#narrative-title')!.textContent = actor ? `Um encontro com ${actor}` : 'A baía tem uma história';
    this.host.querySelector('#narrative-text')!.textContent = occurrence.text;
    const choices = this.simulation.narrative.availableChoices(occurrenceId);
    this.host.querySelector('#narrative-choices')!.innerHTML = choices.map(c => `<button data-action="choose" data-choice="${escape(c.id)}">${escape(c.label)}<span>↗</span></button>`).join('');
    this.host.querySelector<HTMLElement>('#narrative-modal')!.hidden = false;
  }

  closeNarrative(): void { this.activeOccurrence = undefined; this.host.querySelector<HTMLElement>('#narrative-modal')!.hidden = true; this.update(true); }
  toast(message: string, error = false): void {
    const element = document.querySelector<HTMLElement>('#toast')!; element.textContent = message; element.classList.add('visible'); element.classList.toggle('error', error);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => element.classList.remove('visible'), 4800);
  }
  reset(): void { this.socialOffset = 0; this.selectedCitizen = undefined; this.selectedBuilding = undefined; this.dismissed = new Set(); this.closeNarrative(); this.update(true); }

  update(force = false): void {
    const now = performance.now(); const world = this.simulation.world;
    if (!force && now - this.lastUpdate < 250) return;
    this.lastUpdate = now;
    if (!force && this.lastRevision === world.revision && this.lastTime === world.time) return;
    this.lastRevision = world.revision; this.lastTime = world.time;
    const calendar = calendarAt(world.time); const region = world.regions[world.player.position.regionId] ?? Object.values(world.regions)[0];
    const date = new Date(Date.UTC(calendar.year, calendar.month - 1, calendar.day));
    this.host.querySelector('#date-label')!.textContent = date.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
    this.host.querySelector('#clock-label')!.textContent = timeString(world.time);
    this.host.querySelector('#temperature-label')!.textContent = `${Math.round(region?.weather.temperature ?? 18)}°`;
    this.host.querySelector('#weather-label')!.textContent = `${weatherNames[region?.weather.condition ?? 'clear']} · ${seasonNames[calendar.season] ?? calendar.season}`;
    this.host.querySelector('#weather-symbol')!.textContent = ({ clear: '☼', cloudy: '☁', fog: '≋', rain: '☂', snow: '❄', storm: 'ϟ' })[region?.weather.condition ?? 'clear'];
    this.host.querySelector('#location-label')!.textContent = (region?.name ?? 'Blackwater Bay').toUpperCase();
    this.host.querySelector('#population-label')!.textContent = `${Object.values(world.citizens).filter(c => c.alive).length} vidas · ${Object.keys(world.regions).length} regiões`;
    this.host.querySelector('#player-name')!.textContent = world.player.name;
    this.host.querySelector('#player-money')!.textContent = money(world.accounts[world.player.accountId]?.balanceCents ?? 0);
    const inspector = this.host.querySelector<HTMLElement>('#inspector')!;
    inspector.classList.toggle('is-hidden', !this.showInspector); inspector.inert = !this.showInspector; inspector.setAttribute('aria-hidden', String(!this.showInspector));
    this.host.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.action === `tab-${this.tab}`)));
    const panel = this.host.querySelector('#inspector-content')!;
    panel.innerHTML = this.tab === 'world' ? this.worldPanel(world) : this.tab === 'scheduler' ? this.schedulerPanel() : this.tab === 'life' ? renderLifePanel(world, id => this.simulation.objects.available(world.player.id, id)) : this.citizenPanel(world);
    const pending = [...world.narrative.occurrences].reverse().find(o => !o.resolved && !this.dismissed.has(o.id));
    if (pending && !this.activeOccurrence) this.showNarrative(pending.id);
  }

  private worldPanel(world: WorldState): string {
    const counts = this.simulation.population.brainCounts();
    const locals = Object.values(world.citizens).filter(c => c.alive && Math.hypot(c.position.x - world.player.position.x, c.position.y - world.player.position.y) < 1200).sort((a, b) => Math.hypot(a.position.x - world.player.position.x, a.position.y - world.player.position.y) - Math.hypot(b.position.x - world.player.position.x, b.position.y - world.player.position.y)).slice(0, 4);
    return `<div class="minimap" aria-label="Mapa regional"><svg viewBox="0 0 260 94" role="img"><path d="M0 65 Q36 56 60 69 T130 64 T200 70 T260 61 L260 94 L0 94" fill="#2e4d55"/><path d="M4 24L250 24M4 46L250 46M42 5L42 65M112 5L112 65M185 5L185 65" stroke="#4b5b4c" stroke-width="4"/><path d="M9 6L29 6L29 50L9 50Z" fill="#2a4236"/><circle cx="${Math.min(250, Math.max(8, world.player.position.x / 6400 * 244 + 8))}" cy="${Math.min(69, Math.max(8, world.player.position.y / 1000 * 62))}" r="4" fill="#d9c28b"/><text x="198" y="85" fill="#839e9c" font-size="7" letter-spacing="2">ATLÂNTICO</text><text x="12" y="84" fill="#a9b4a3" font-size="7">COSTA → INTERIOR</text></svg></div>
      <p class="panel-intro">Uma cidade em movimento, mesmo quando esperas.</p>
      <div class="stat-grid"><div><strong>${counts.individual}</strong><span>Cérebro A</span></div><div><strong>${counts.batch}</strong><span>Cérebro B</span></div><div><strong>${counts.simple}</strong><span>Cérebro C</span></div></div>
      <div class="section-label">POR PERTO <span>clica para conhecer</span></div>
      <div class="citizen-list">${locals.map(c => `<button class="citizen-row" data-action="select-citizen" data-id="${escape(c.id)}"><span class="avatar" style="--shirt:${escape('#' + c.appearance.shirt.toString(16).padStart(6, '0'))}">${escape(c.name.split(' ').map(p => p[0]).slice(0, 2).join(''))}</span><span><strong>${escape(c.name)}</strong><small>${escape(activityNames[c.activity.kind] ?? c.activity.kind)}</small></span><span class="row-arrow">›</span></button>`).join('') || '<p class="muted">Ninguém por perto neste momento.</p>'}</div>
      <div class="section-label">REGIÕES VIVAS</div><div class="regions-list">${Object.values(world.regions).map(region => `<div><span>${escape(region.name)}</span><small>${Math.round(region.weather.temperature)}° · ${escape(weatherNames[region.weather.condition])}</small><i style="--fill:${Math.round(region.vegetation * 100)}%"></i></div>`).join('')}</div>
      <div class="section-label">ÚLTIMOS ACONTECIMENTOS</div>${this.logHTML(world)}`;
  }

  private citizenPanel(world: WorldState): string {
    const citizen = this.selectedCitizen ? world.citizens[this.selectedCitizen] : undefined;
    if (!citizen && this.selectedBuilding) {
      const building = world.buildings[this.selectedBuilding]; if (building) return `<span class="eyebrow">${escape(building.kind === 'home' ? 'RESIDÊNCIA' : building.kind === 'shop' ? 'COMÉRCIO LOCAL' : 'ESTABELECIMENTO')}</span><h3>${escape(building.name)}</h3><p class="panel-intro">Um lugar persistente na vida dos habitantes da baía.</p><dl><dt>Residentes</dt><dd>${building.residents.length} / ${building.capacity}</dd><dt>Empregados</dt><dd>${building.employees.length} / ${building.jobs}</dd><dt>Posição</dt><dd>${Math.round(building.position.x)}, ${Math.round(building.position.y)} m</dd><dt>Conta</dt><dd>${money(world.accounts[building.accountId]?.balanceCents ?? 0)}</dd></dl><div class="section-label">QUEM VIVE OU TRABALHA AQUI</div>${[...building.residents, ...building.employees].map(id => world.citizens[id]).filter((c): c is Citizen => Boolean(c)).slice(0, 12).map(c => `<button class="simple-row" data-action="select-citizen" data-id="${escape(c.id)}">${escape(c.name)}<span>↗</span></button>`).join('')}`;
    }
    if (!citizen) return `<div class="empty-panel"><span>◇</span><h3>Cada pessoa tem uma vida.</h3><p>Seleciona um cidadão no mapa ou na lista «A baía» para consultar necessidades, objetivos e memórias.</p><p class="muted">Os cidadãos são adultos, com identidade e estado persistentes.</p></div>`;
    const meters = Math.round(Math.hypot(citizen.position.x - world.player.position.x, citizen.position.y - world.player.position.y));
    const relationship = citizen.relationships[world.player.id];
    const bars = [{ label: 'Saciedade', value: 100 - citizen.needs.hunger }, { label: 'Energia', value: citizen.needs.energy }, { label: 'Social', value: citizen.needs.social }, { label: 'Segurança', value: citizen.needs.safety }];
    return `<div class="profile-top"><span class="avatar large" style="--shirt:#${citizen.appearance.shirt.toString(16).padStart(6, '0')}">${escape(citizen.name.split(' ').map(p => p[0]).slice(0, 2).join(''))}</span><div><h3>${escape(citizen.name)}</h3><p>${citizen.age} anos · ${escape(citizen.occupation)}</p></div></div><div class="citizen-tags"><span>${citizen.origin === 'manual' ? 'Personagem manual' : 'Origem procedural'}</span><span>${escape(brainNames[citizen.brain])}</span></div><p class="activity-line"><span class="live-dot"></span>${escape(activityNames[citizen.activity.kind] ?? citizen.activity.kind)}<small>${meters} m de ti</small></p>
      <div class="need-bars">${bars.map(b => `<div><span>${b.label}</span><strong>${Math.round(b.value)}</strong><i><em style="width:${Math.max(0, Math.min(100, b.value))}%;${b.value < 30 ? 'background:#ba8568' : ''}"></em></i></div>`).join('')}</div>
      <div class="profile-actions"><button data-action="interact" class="primary-action">Conversar ◇</button><button data-action="approach">Aproximar</button></div>
      <dl><dt>Próxima decisão</dt><dd>${timeString(citizen.nextDecisionAt)}</dd><dt>Estado emocional</dt><dd>${escape(citizen.emotion)}</dd><dt>Conta</dt><dd>${money(world.accounts[citizen.accountId]?.balanceCents ?? 0)}</dd><dt>Afinidade contigo</dt><dd>${Math.round(relationship?.affinity ?? 0)}</dd><dt>Confiança</dt><dd>${Math.round(relationship?.trust ?? 0)}</dd></dl>
      ${renderSocialInspector(this.simulation, citizen.id, this.socialOffset)}
      <div class="section-label">OBJETIVOS ATUAIS</div>${citizen.goals.length ? citizen.goals.map(g => `<p class="detail-note">◇ ${escape(({ work: 'Cumprir o turno', rest: 'Descansar', eat: 'Procurar uma refeição', socialize: 'Encontrar companhia', shelter: 'Encontrar abrigo', explore: 'Explorar a cidade' })[g.kind])}</p>`).join('') : '<p class="muted">Sem urgências.</p>'}
      <div class="section-label">MEMÓRIAS RECENTES</div>${citizen.memories.slice(-4).reverse().map(m => `<p class="memory"><small>${timeString(m.at)}</small>${escape(m.summary)}</p>`).join('') || '<p class="muted">A biografia ainda está a começar.</p>'}
      <div class="section-label">VÍNCULOS PERSISTENTES</div><p class="detail-note">${Object.keys(citizen.relationships).length} relações · ${citizen.knowledge.length} conhecimentos · ${citizen.traits.map(escape).join(', ')}</p>${renderDevelopment(world, citizen.id)}`;
  }

  private schedulerPanel(): string {
    const sim = this.simulation; const pending = sim.scheduler.pending; const metrics = sim.scheduler.metrics;
    return `<div class="engine-badge"><span class="live-dot"></span>SIMULAÇÃO DETERMINÍSTICA</div><p class="panel-intro">O relógio avança com as tuas ações. Cada motor agenda apenas a próxima atualização necessária.</p><dl><dt>Seed</dt><dd class="monospace">${escape(sim.world.seed)}</dd><dt>Minuto lógico</dt><dd>${sim.world.time.toLocaleString('pt-PT')}</dd><dt>Revisão do mundo</dt><dd>${sim.world.revision.toLocaleString('pt-PT')}</dd><dt>Tarefas pendentes</dt><dd>${pending.length}</dd><dt>Execuções</dt><dd>${metrics.executed.toLocaleString('pt-PT')}</dd><dt>Decisões da população</dt><dd>${sim.world.stats.decisions.toLocaleString('pt-PT')}</dd><dt>Transições de cérebro</dt><dd>${sim.world.stats.brainTransitions}</dd><dt>Salários transferidos</dt><dd>${money(sim.world.stats.wagesPaidCents)}</dd></dl>
      <div class="section-label">PRÓXIMAS ATUALIZAÇÕES</div><div class="task-list">${pending.slice(0, 6).map(task => `<div><span>${escape(task.kind)}</span><small>${timeString(task.dueAt)} · p${task.priority}</small></div>`).join('')}</div>
      <div class="section-label">CUSTO POR MOTOR</div><div class="task-list">${Object.entries(metrics.byKind).slice(0, 6).map(([kind, cost]) => `<div><span>${escape(kind)}</span><small>${(cost.totalMs / Math.max(1, cost.count)).toFixed(2)} ms / lote</small></div>`).join('') || '<p class="muted">Avança o tempo para medir.</p>'}</div>
      <div class="section-label">FERRAMENTAS LOCAIS</div><button class="wide-button" data-action="storm">ϟ Demonstrar tempestade costeira</button><div class="two-buttons"><button data-action="export">Exportar save</button><button data-action="import">Importar save</button></div><p class="fine-print">A tempestade altera o estado real do ambiente. Os saves incluem o relógio, RNG, cidadãos e tarefas pendentes. Tudo funciona localmente.</p>`;
  }

  private logHTML(world: WorldState): string {
    return `<div class="event-log">${world.log.slice(-4).reverse().map(entry => `<p><time>${timeString(entry.at)}</time><span>${escape(entry.message)}</span></p>`).join('') || '<p class="muted">A cidade acaba de acordar.</p>'}</div>`;
  }
}
