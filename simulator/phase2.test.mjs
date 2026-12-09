import test from 'node:test';
import assert from 'node:assert/strict';
import { play, decisionKey, observe } from './engine.mjs';
import { levels, runExperiment } from './experiment.mjs';
import { isOracle, createOracle, oracleDecision } from './oracle.mjs';
import { cards, choices, deal, rng } from './rules.mjs';
import { createStrategy, strategies } from './strategy.mjs';
import { generators, uniformInteger, xoshiroWords } from './random.mjs';

const byId = id => cards.find(card => card.id === id);
const run = (suit, ranks) => ({ type: 'run', cards: ranks.map(rank => byId(`${rank}_${suit}`)) });
const options = { games: 100, seed: 20261209, workers: 2, threshold: 0.02, suite: 'torneo', strategies: levels };

test('última carta: distingue victoria propia, tablas seguras y ahorcar para perder', () => {
  const center = byId('5_oros').index;
  const obs = { hand: [], ownMelds: [run('oros', [1, 2, 3, 4]), run('copas', [1, 2, 3, 4])],
    rivalMelds: [], rivalSize: 4, stockSize: 0, center, source: 'discard', turn: 26 };
  for (const id of [...levels, 'L4-selectivo']) {
    const policy = createStrategy(strategies.get(id), 2);
    assert.equal(policy.decide(obs, 'center', choices(center, [], obs.ownMelds).reverse()).action.kind, 'attach');
    const hang = [{ kind: 'hang' }, { kind: 'allow' }];
    const onOpponentDraw = { ...obs, ownMelds: [], rivalMelds: obs.ownMelds, source: 'draw' };
    assert.equal(policy.decide(onOpponentDraw, 'hang', hang).action.kind, 'allow');
  }
});

test('telemetría separa consulta, efecto sobre puntaje y efecto sobre acción', () => {
  const hand = ['4_espadas','6_espadas','5_bastos','7_bastos'].map(id => byId(id).index);
  const obs = { hand, ownMelds: [run('oros', [1,2,3,4,5])], rivalMelds: [run('copas', [1,2,3])],
    rivalSize: 5, stockSize: 21, center: null, source: null, turn: 7 };
  const actions = hand.map(card => ({ kind: 'discard', card }));
  const policy = createStrategy(strategies.get('L1'), 15);
  assert.deepEqual(policy.measure(obs, 'discard', actions), {
    index: 3, withoutHistory: 3, consulted: false, scoreChanged: false
  });
  policy.observe({ kind: 'reject', own: true, card: byId('5_espadas').index, turn: 6 }, obs);
  assert.deepEqual(policy.measure(obs, 'discard', actions), {
    index: 1, withoutHistory: 3, consulted: true, scoreChanged: true
  });
});

test('ejecutar políticas sombra no altera los resultados del torneo', async () => {
  const reference = await runExperiment(options);
  const instrumented = await runExperiment({ ...options, counterfactual: true, forksPerMatch: 3 });
  assert.deepEqual(reference.rows, instrumented.rows);
  assert.ok(instrumented.forks.length > 0);
  const [first, ...rest] = Object.values(instrumented.telemetry);
  assert.equal(first.consultedHistory, 0);
  assert.equal(first.actionChanged, 0);
  for (const row of rest) {
    assert.equal(row.alternatives, first.alternatives);
    assert.ok(row.actionChanged <= row.scoreChanged);
    assert.ok(row.scoreChanged <= row.consultedHistory);
  }
  const again = await runExperiment({ ...options, workers: 1, counterfactual: true, forksPerMatch: 3 });
  assert.deepEqual(again.telemetry, instrumented.telemetry);
  assert.deepEqual(again.forks, instrumented.forks);
});

test('la bifurcación muda solo una acción y valida el prefijo', () => {
  const create = () => [0, 1].map(seat => createStrategy(strategies.get('L3'), 51 + seat));
  let intervention;
  const observers = { observe() {}, decide({ obs, phase, actions, ordinal, seat, original }) {
    if (intervention) return;
    intervention = { ordinal, seat, original, replacement: (original + 1) % actions.length,
      signature: decisionKey(obs, phase, actions) };
  } };
  const settings = { first: 0, seed: 83714902, trace: true, verify: true };
  const base = play({ ...settings, players: create(), observers });
  assert.ok(intervention);
  const fork = play({ ...settings, players: create(), intervention });
  const prefix = event => event.kind === 'decision';
  assert.notDeepEqual(base.events.find(prefix).chosen, fork.events.find(prefix).chosen);
  assert.deepEqual(base.events.slice(0, base.events.findIndex(prefix)), fork.events.slice(0, fork.events.findIndex(prefix)));
  assert.throws(() => play({ ...settings, players: create(), intervention: { ...intervention, signature: 'otro' } }),
    /divergió antes/);
});

test('Oracle tiene acceso por capacidad, ve solo la mano rival y queda fuera del juego normal', async () => {
  const player = createOracle(31, rng);
  const base = createStrategy(strategies.get('L4'), 31);
  assert.equal(isOracle(base), false);
  assert.equal(isOracle(player), true);
  assert.equal(strategies.has('Oracle'), false);
  assert.throws(() => play({ seed: 1, first: 0, players: [player, base] }), /solo está habilitado/);
  await assert.rejects(runExperiment({ ...options, suite: 'oracle' }), /requiere modo laboratorio/);
  const center = byId('6_espadas').index;
  const rivalHand = ['7_espadas','10_espadas'].map(id => byId(id).index);
  const safe = byId('1_copas').index;
  const obs = { hand: [center, safe], ownMelds: [], rivalMelds: [
    run('oros', [3,4,5]), run('bastos', [10,11,12])],
  center: null, source: null, rivalSize: 2, stockSize: 4, turn: 20 };
  const actions = obs.hand.map(card => ({ kind: 'discard', card }));
  const result = oracleDecision(player, obs, 'discard', actions, rivalHand);
  assert.equal(result.action.card, safe);
  const swapped = [byId('2_espadas').index, byId('3_espadas').index];
  const withoutPair = oracleDecision(player, obs, 'discard', actions, swapped);
  assert.equal(withoutPair.action.card, center);
  assert.throws(() => oracleDecision(base, obs, 'discard', actions, rivalHand), /reservado/);
  const trusted = createOracle(12, rng);
  const valid = play({ seed: 1, first: 0, players: [trusted, base], laboratory: true, verify: true });
  assert.ok(valid.turns > 0);
});

test('xoshiro128** coincide con el vector de referencia y cambia los repartos con el mismo identificador', async () => {
  const random = xoshiroWords([1,2,3,4]);
  assert.deepEqual(Array.from({ length: 8 }, () => Math.floor(random() * 2 ** 32)),
    [11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849]);
  const xoshiro = generators.xoshiro128ss;
  const seed = 83714902;
  assert.deepEqual(deal(xoshiro(seed)), deal(xoshiro(seed)));
  assert.notDeepEqual(deal(xoshiro(seed)), deal(rng(seed)));
  const running = xoshiro(seed);
  for (let i = 0; i < 100; i++) assert.ok(uniformInteger(running, 39) < 39);
  const first = await runExperiment(options);
  const seeds = [...new Set(first.rows.map(row => row.seed))];
  const second = await runExperiment({ ...options, prng: 'xoshiro128ss', dealSeeds: seeds });
  assert.deepEqual(first.rows.map(row => row.seed), second.rows.map(row => row.seed));
  const independent = await runExperiment({ ...options, prng: 'xoshiro128ss', excludeSeeds: seeds });
  assert.ok(independent.rows.every(row => !seeds.includes(row.seed)));
});
