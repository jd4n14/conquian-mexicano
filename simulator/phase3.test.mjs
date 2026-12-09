import test from 'node:test';
import assert from 'node:assert/strict';
import { assertState, continueGame, observe, play } from './engine.mjs';
import { cards, choices, deal, rng } from './rules.mjs';
import { continuationPolicy, chooseRollout, rolloutValues, sampleWorld } from './rollout.mjs';
import { generators } from './random.mjs';
import { makeDeals, runTasks } from './phase3-run.mjs';

const card = id => cards.find(value => value.id === id);
const ids = array => array.map(id => card(id).index);
const run = (suit, ranks) => ({ type: 'run', cards: ranks.map(rank => card(`${rank}_${suit}`)) });
const players = [continuationPolicy, continuationPolicy];

function gameState({ hands, melds, center }) {
  const inPlay = new Set([...hands.flat(), ...melds.flat().flatMap(group => group.cards.map(c => c.index)), center]);
  return { hands, melds, center, stock: [], source: 'draw', turns: 27,
    dead: cards.filter(item => !inPlay.has(item.index)).map(item => item.index) };
}

test('un mundo muestral conserva tamaños, elimina descartes recordados y fija la mano de Oracle', () => {
  const obs = { hand: ids(['2_bastos', '3_bastos']), ownMelds: [], rivalMelds: [], rivalSize: 6,
    center: card('4_bastos').index, source: 'draw', stockSize: 14, turn: 17 };
  const dead = ids(['1_oros', '2_oros']);
  const exact = ids(['1_copas', '2_copas', '3_copas', '4_copas', '5_copas', '6_copas']);
  const random = generators.xoshiro128ss(7);
  for (const known of [undefined, exact]) {
    const belief = { dead, confirmed: ids(['1_copas']) };
    const world = sampleWorld(obs, belief, random, known);
    assert.equal(world.rival.length, 6);
    assert.equal(world.stock.length, 14);
    assert.ok(dead.every(value => world.dead.includes(value)));
    assert.ok(world.rival.includes(card('1_copas').index));
    if (known) assert.deepEqual(world.rival, known);
    assertState({ hands: [obs.hand, world.rival], stock: world.stock, dead: world.dead,
      melds: [[], []], center: obs.center });
  }
});

test('la continuación legítima es invariante a cambiar una carta oculta y alterar el mazo real', () => {
  const source = deal(rng(88));
  const state = { hands: [source.slice(0, 8), source.slice(8, 16)], melds: [[], []],
    center: null, source: null, turns: 1, stock: source.slice(16), dead: [] };
  const alternate = structuredClone(state);
  [alternate.hands[1][0], alternate.stock[3]] = [alternate.stock[3], alternate.hands[1][0]];
  alternate.stock.reverse();
  const values = candidate => {
    const obs = observe(candidate, 0);
    const actions = obs.hand.map(card => ({ kind: 'discard', card }));
    return rolloutValues({ obs, phase: 'discard', actions, belief: { dead: [], confirmed: [] },
      samples: 4, seed: 743, verify: true });
  };
  assert.deepEqual(values(state), values(alternate));
});

test('continuaciones de centro y pago coinciden con el motor al usar un mundo de control conocido', () => {
  const seed = 83714902;
  const stock = deal(rng(seed)).slice(16);
  const retired = [];
  const latest = [];
  const points = new Map();
  const observers = {
    observe(seat, event, obs) {
      latest[seat] = obs;
      if (seat === 0 && event.kind === 'draw') assert.equal(stock.pop(), event.card);
      if (seat === 0 && event.kind === 'reject') retired.push(event.card);
    },
    decide(point) {
      if (!points.has(point.phase)) points.set(point.phase, {
        ...point, world: { rival: [...latest[1 - point.seat].hand], stock: [...stock], dead: [...retired] }
      });
    }
  };
  const reference = play({ seed, first: 0, players, observers, verify: true });
  for (const phase of ['center', 'discard']) {
    const point = points.get(phase);
    assert.ok(point);
    const result = continueGame({ ...point, action: point.original, players, verify: true });
    assert.equal(result.winner, reference.winner === null ? null : reference.winner ^ point.seat);
    assert.equal(result.turns, reference.turns);
    assert.equal(result.end, reference.end);
  }
});

test('una continuación de ahorcamiento aplica exactamente la jugada pendiente', () => {
  const center = card('5_oros').index;
  const state = gameState({
    hands: [ids(['1_espadas','2_espadas','3_espadas','4_espadas','5_espadas','6_espadas','7_espadas','10_espadas']), []],
    melds: [[], [run('oros', [1, 2, 3, 4]), run('copas', [1, 2, 3, 4])]], center
  });
  const obs = observe(state, 0);
  const world = { rival: [], stock: [], dead: state.dead };
  const settings = { obs, world, phase: 'hang', players, verify: true };
  assert.equal(continueGame({ ...settings, action: 0 }).winner, 1);
  assert.equal(continueGame({ ...settings, action: 1 }).winner, null);
});

test('el planificador prefiere tablas a regalar la última carta que gana para el rival', () => {
  const center = card('6_espadas').index;
  const state = gameState({
    hands: [ids(['1_oros', '2_oros', '1_copas', '2_copas', '6_bastos']), ids(['7_espadas', '10_espadas'])],
    melds: [[run('espadas', [3, 4, 5])], [run('oros', [3, 4, 5]), run('bastos', [10, 11, 12])]], center
  });
  const obs = observe(state, 0);
  const actions = choices(center, obs.hand, obs.ownMelds);
  const values = rolloutValues({ obs, phase: 'center', actions, belief: { dead: [], confirmed: [] },
    exactHand: state.hands[1], samples: 4, seed: 7, verify: true });
  assert.deepEqual(values, [0.5, 0]);
  assert.equal(chooseRollout(values, 1), 0);
  assert.equal(chooseRollout([0.5, 0.5], 1), 1);
});

test('la agenda cruza dos evaluadores y cuatro tipos de información sin cambiar con los workers', async () => {
  const tasks = makeDeals('prueba', 2).map(deal => ({ kind: 'evaluate', deal, samples: 2, verify: true }));
  const direct = await runTasks(tasks, 1);
  const parallel = await runTasks(tasks, 2);
  const resultsOnly = output => output.map(({ rows }) => rows.map(({ nanos, ...row }) => row));
  assert.deepEqual(resultsOnly(direct), resultsOnly(parallel));
  for (const { rows } of direct) {
    assert.equal(rows.length, 32);
    assert.ok(rows.every(row => row.score === 1 || row.score === 0.5 || row.score === 0));
    assert.ok(rows.filter(row => row.id.startsWith('H')).every(row => row.rollouts === 0));
    assert.ok(rows.filter(row => row.id.startsWith('P')).some(row => row.rollouts > 0));
  }
});
