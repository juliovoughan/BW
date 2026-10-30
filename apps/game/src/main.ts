import { IndexedDbSaveStore, parseSave, serializeSave, type Position, type SaveSnapshot } from '@blackwater/core';
import { createSimulation, Simulation } from '@blackwater/simulation';
import { BayScene, MAP } from './scene';
import { BayControls } from './controls';
import { BayUI } from './ui';
import './style.css';

interface BrowserDebugAPI {
  readonly simulation: Simulation;
  advance(minutes: number): ReturnType<Simulation['advance']>;
  move(position: Position): ReturnType<Simulation['movePlayer']>;
  interact(citizenId: string): ReturnType<Simulation['interact']>;
  choose(occurrenceId: string, choiceId: string): ReturnType<Simulation['choose']>;
  selectCitizen(id: string): void;
  save(): Promise<void>;
  load(): Promise<void>;
  ready: boolean;
}
declare global { interface Window { __blackwater: BrowserDebugAPI } }

async function start(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const requestedCount = Number(params.get('population') ?? 100);
  const population = Number.isSafeInteger(requestedCount) && requestedCount >= 1 && requestedCount <= 3000 ? requestedCount : 100;
  let simulation = createSimulation({ seed: params.get('seed') || 'blackwater-bay', population });
  const store = new IndexedDbSaveStore();
  let ui: BayUI;
  let controls: BayControls;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;

  const status = (text: string) => {
    document.querySelector('#time-mode-label')!.textContent = text;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { document.querySelector('#time-mode-label')!.textContent = 'À tua espera'; }, 1600);
  };
  const reportError = (error: unknown): void => {
    console.error(error);
    ui.toast(error instanceof Error ? error.message : String(error), true);
  };
  const run = (action: () => void): void => { try { action(); } catch (error) { reportError(error); } };

  const scene = new BayScene(document.querySelector<HTMLElement>('#viewport')!, simulation.world, {
    selectCitizen: id => { ui.selectCitizen(id); scene.select(id); },
    selectBuilding: id => { ui.selectBuilding(id); scene.select(id); },
    moveTo: position => { if (!ui.hasModal) { controls.goTo(position); scene.followPlayer(); } },
  });

  const move = (position: Position): ReturnType<Simulation['movePlayer']> => {
    if (position.x < 0 || position.x > MAP.width || position.y < 0 || position.y > 850) {
      const result = { ok: false, reason: 'A área jogável deste protótipo termina aqui. As outras regiões continuam em simulação.' };
      ui.toast(result.reason); return result;
    }
    const result = simulation.movePlayer(position);
    if (!result.ok) ui.toast(result.reason ?? 'Não é possível caminhar nessa direção.', true);
    else if (result.reason) ui.toast(`O percurso foi interrompido: ${result.reason}`);
    status('O tempo acompanha os teus passos'); ui.update(true);
    return result;
  };
  const interact = (citizenId?: string): ReturnType<Simulation['interact']> => {
    controls?.clear();
    const citizen = citizenId ? simulation.world.citizens[citizenId] : Object.values(simulation.world.citizens)
      .filter(c => c.alive)
      .sort((a, b) => Math.hypot(a.position.x - simulation.world.player.position.x, a.position.y - simulation.world.player.position.y) - Math.hypot(b.position.x - simulation.world.player.position.x, b.position.y - simulation.world.player.position.y))[0];
    if (!citizen) { ui.toast('Não há ninguém disponível por perto.'); return { ok: false, reason: 'No nearby citizen' }; }
    ui.selectCitizen(citizen.id); scene.select(citizen.id);
    const pending = simulation.world.narrative.occurrences.find(occurrence => !occurrence.resolved && occurrence.actorIds.includes(citizen.id));
    if (pending) { ui.showNarrative(pending.id); return { ok: true, occurrenceId: pending.id }; }
    const result = simulation.interact(citizen.id);
    if (!result.ok) ui.toast(translateReason(result.reason), true);
    else if (result.occurrenceId) ui.showNarrative(result.occurrenceId);
    ui.update(true); return result;
  };
  const choose = (occurrenceId: string, choiceId: string): ReturnType<Simulation['choose']> => {
    const result = simulation.choose(occurrenceId, choiceId);
    if (result.ok) { ui.closeNarrative(); ui.toast('A conversa passou a fazer parte da história deste mundo.'); }
    else ui.toast(translateReason(result.reason), true);
    ui.update(true); return result;
  };
  const advance = (minutes: number): ReturnType<Simulation['advance']> => {
    controls?.clear();
    const result = simulation.advance(minutes);
    status('O mundo seguiu em frente');
    ui.toast(result.interrupted ? `O avanço parou após ${result.to - result.from} min: ${result.reason ?? 'acontecimento relevante'}` : `${result.to - result.from} minutos passaram na baía.`);
    ui.update(true); return result;
  };
  const replaceSimulation = (save: SaveSnapshot): void => {
    const next = Simulation.fromSave(save);
    simulation.dispose(); simulation = next; controls.clear();
    scene.setWorld(simulation.world); scene.select(undefined); ui.reset();
  };
  const save = async (): Promise<void> => { await store.save('prototype', simulation.snapshot()); ui.toast('Mundo guardado neste dispositivo.'); };
  const load = async (): Promise<void> => {
    const snapshot = await store.load('prototype');
    if (!snapshot) { ui.toast('Ainda não existe um mundo guardado neste dispositivo.'); return; }
    replaceSimulation(snapshot); ui.toast('Mundo carregado: cidadãos, memórias e relógio restaurados.');
  };

  ui = new BayUI(document.querySelector<HTMLElement>('#interface')!, () => simulation, {
    advance: minutes => run(() => { advance(minutes); }),
    interact: id => run(() => { interact(id); }),
    choose: (occurrence, choice) => run(() => { choose(occurrence, choice); }),
    approach: id => run(() => {
      const citizen = simulation.world.citizens[id]; if (!citizen?.alive) return;
      const player = simulation.world.player.position;
      const distance = Math.hypot(citizen.position.x - player.x, citizen.position.y - player.y);
      if (distance <= 75) { ui.toast('Já estás suficientemente perto para conversar.'); return; }
      // Stop short of the citizen's feet, so an indoor actor remains approachable from outside.
      const ratio = (distance - 65) / distance;
      controls.goTo({ x: player.x + (citizen.position.x - player.x) * ratio, y: player.y + (citizen.position.y - player.y) * ratio, regionId: player.regionId });
      scene.followPlayer(); ui.toast(`A caminhar na direção de ${citizen.name}.`);
    }),
    selectCitizen: id => { ui.selectCitizen(id); scene.select(id); },
    save: () => { save().catch(reportError); }, load: () => { load().catch(reportError); },
    exportSave: () => run(() => {
      const text = serializeSave(simulation.snapshot()); const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `blackwater-${simulation.world.time}.save.json`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000); ui.toast('Save exportado. Podes carregá-lo no modo headless.');
    }),
    importSave: file => {
      if (file.size > 32 * 1024 * 1024) { ui.toast('Este protótipo aceita saves até 32 MB.', true); return; }
      file.text().then(text => { replaceSimulation(parseSave(text)); ui.toast('Save importado com sucesso.'); }).catch(reportError);
    },
    storm: () => run(() => { simulation.environment.startStorm(simulation.world.player.position.regionId); ui.toast('A tempestade aproxima-se. Observa o clima e as decisões dos cidadãos.'); ui.update(true); }),
    zoom: delta => scene.zoom(delta), center: () => scene.center(),
  });

  controls = new BayControls({
    position: () => simulation.world.player.position,
    move: position => { try { return move(position).ok; } catch (error) { reportError(error); return false; } },
    moved: () => scene.followPlayer(),
    interact: () => run(() => { interact(ui.selectedId); }),
    toggleInspector: () => ui.toggleInspector(),
  });
  await scene.init();
  scene.setFrameCallback(() => {
    controls.setEnabled(!ui.hasModal);
    controls.update(performance.now());
    ui.update();
  });
  window.__blackwater = {
    get simulation() { return simulation; },
    advance, move, interact: id => interact(id), choose,
    selectCitizen: id => { ui.selectCitizen(id); scene.select(id); },
    save, load, ready: true,
  };
  document.querySelector<HTMLElement>('#loading')!.classList.add('done');
  setTimeout(() => document.querySelector('#loading')?.remove(), 600);
  window.addEventListener('beforeunload', () => { simulation.dispose(); controls.destroy(); scene.destroy(); void store.close(); });
}

function translateReason(reason?: string): string {
  if (!reason) return 'Não foi possível concluir a interação.';
  if (reason.includes('cooldown')) return 'Esta conversa precisa de algum tempo antes de acontecer de novo.';
  if (reason.includes('awaiting a choice')) return 'Já tens uma conversa por concluir. Escolhe uma resposta ou continua a observar.';
  if (reason.includes('eligible')) return 'Não há um participante adulto disponível para este encontro.';
  return reason;
}

start().catch(error => {
  console.error(error);
  document.querySelector('#loading')?.remove();
  const fatal = document.querySelector<HTMLElement>('#fatal')!; fatal.hidden = false;
  fatal.textContent = `Não foi possível abrir Blackwater Bay.\n\n${error instanceof Error ? error.message : String(error)}\n\nConsulta a consola do navegador para mais detalhes. Os teus saves locais não foram alterados.`;
});
