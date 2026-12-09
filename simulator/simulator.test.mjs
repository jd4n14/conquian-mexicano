import test from 'node:test';
import assert from 'node:assert/strict';
import { assertState, observe, play } from './engine.mjs';
import { cards, choices, deal, isValidMeld, rng } from './rules.mjs';
import { createStrategy, strategies } from './strategy.mjs';
import { posterior } from './opponent.mjs';
import { interval, levels, matchupList, runExperiment } from './experiment.mjs';
import { renderReport } from './report.mjs';

const id = (value, suit = 'oros') => cards.find(card => card.value === value && card.suit === suit).index;
const make = (name, overrides) => createStrategy({ ...strategies.get(name), ...overrides }, 4321);
const sample = {
  hand: [id(4), id(5), id(11, 'copas'), id(12, 'bastos')], rivalSize: 8,
  ownMelds: [], rivalMelds: [], stockSize: 17, center: null, source: null, turn: 7
};
const discard = sample.hand.map(card => ({ kind: 'discard', card }));
const event = (card, kind = 'reject', own = true) => ({ kind, own, card, turn: 1 });

test('baraja y combinaciones comparten los validadores del navegador', () => {
  assert.equal(cards.length, 40);
  assert.equal(new Set(cards.map(card => card.id)).size, 40);
  assert.ok(cards.every(card => ![8, 9].includes(card.value)));
  assert.equal(isValidMeld([id(7), id(10), id(11)].map(i => cards[i])).type, 'run');
  assert.equal(isValidMeld([id(7), id(11), id(12)].map(i => cards[i])).valid, false);
  const ranks = ['copas', 'espadas', 'bastos'].map(suit => id(4, suit));
  assert.equal(choices(id(4), ranks, []).filter(choice => choice.kind === 'meld').length, 4);
  const run = [{ type: 'run', cards: [id(5), id(6), id(7)].map(i => cards[i]) }];
  assert.deepEqual(choices(id(10), [], run)[0].updated.map(card => card.value), [5, 6, 7, 10]);
  assert.deepEqual(deal(rng(301)), deal(rng(301)));
  assert.notDeepEqual(deal(rng(301)), deal(rng(302)));
});

test('conservación, ausencia de duplicados y terminación en los cinco niveles', () => {
  let wins = 0;
  let ties = 0;
  for (let seed = 0; seed < 180; seed++) {
    const result = play({ seed, first: seed % 2, exchange: seed % 3 === 0, verify: true,
      players: [make(levels[seed % 5]), make(levels[(seed + 1) % 5])] });
    assert.ok(result.turns > 0 && result.turns < 80);
    if (result.winner === null) {
      assert.ok(result.scores.every(score => score < 9));
      ties++;
    } else {
      assert.equal(result.scores[result.winner], 9);
      wins++;
    }
    for (const stats of result.statistics) {
      assert.equal(stats.discardDecisions, stats.discarded);
      assert.ok(stats.helpful + stats.defensive <= stats.discarded);
      assert.equal(Object.values(stats.hist).reduce((a, b) => a + b, 0), stats.decisions);
    }
  }
  assert.ok(wins > 0 && ties > 0);
});

test('el motor valida acciones y detecta un estado con cartas duplicadas', () => {
  const shuffled = deal(rng(7));
  const broken = { hands: [shuffled.slice(0, 8), shuffled.slice(0, 8)],
    stock: shuffled.slice(16), melds: [[], []], dead: [], center: null };
  assert.throws(() => assertState(broken), /conservación/);
  const illegal = { decide: () => ({ action: { kind: 'pass' } }) };
  assert.throws(() => play({ seed: 7, first: 0, players: [illegal, make('L0')] }), /acción ilegal/);
});

test('se puede ahorcar un pase, y un rechazo definitivo nunca vuelve a ofrecerse', () => {
  const force = {
    decide(obs, phase, actions) {
      if (phase === 'hang') return { action: actions[0] };
      if (phase === 'center') return { action: actions.find(action => action.kind === 'meld') ?? actions.at(-1) };
      return { action: actions[0] };
    }
  };
  let hangs = 0;
  for (let seed = 0; seed < 30; seed++) {
    const result = play({ seed, first: 0, players: [force, force], verify: true, trace: true });
    const dead = new Set();
    let center;
    for (const entry of result.events.filter(entry => entry.kind !== 'decision')) {
      assert.ok(!dead.has(entry.card));
      if (entry.kind === 'draw' || entry.kind === 'discard') center = entry.card;
      else assert.equal(entry.card, center);
      if (entry.kind === 'reject') dead.add(entry.card);
      if (entry.kind === 'hang') hangs++;
    }
  }
  assert.ok(hangs > 0);
});

test('cambiar la mano oculta y el orden del mazo no cambia observación ni decisión', () => {
  const deck = deal(rng(42));
  const state = {
    stock: deck.slice(16, 39), hands: [deck.slice(0, 8), deck.slice(8, 16)], melds: [[], []],
    turns: 1, center: deck[39], source: 'draw', dead: []
  };
  const alternative = structuredClone(state);
  [alternative.hands[1][0], alternative.stock[0]] = [alternative.stock[0], alternative.hands[1][0]];
  alternative.stock.reverse();
  assertState(state);
  assertState(alternative);
  const a = observe(state, 0);
  const b = observe(alternative, 0);
  assert.deepEqual(a, b);
  const actions = a.hand.map(card => ({ kind: 'discard', card }));
  for (const level of [...levels, 'L4-selectivo']) {
    assert.deepEqual(make(level).decide(a, 'discard', actions), make(level).decide(b, 'discard', actions));
  }
  a.hand.pop();
  assert.equal(state.hands[0].length, 8);
});

test('las estrategias reciben solo eventos visibles, y el cambio revela solo la carta propia cedida', () => {
  const observations = [[], []];
  const initial = [[], []];
  const players = [0, 1].map(seat => ({
    remembers: true,
    observe(event, obs) {
      assert.deepEqual(Object.keys(obs).sort(), ['center', 'hand', 'ownMelds', 'rivalMelds',
        'rivalSize', 'source', 'stockSize', 'turn']);
      assert.deepEqual(Object.keys(event).sort(), ['card', 'kind', 'own', 'turn']);
      observations[seat].push(event);
    },
    decide(obs, phase, actions) {
      if (phase === 'exchange') initial[seat] = [...obs.hand];
      assert.ok(Object.isFrozen(actions) && actions.every(Object.isFrozen));
      return { action: actions[0] };
    }
  }));
  play({ seed: 43, first: 0, players, exchange: true });
  observations.forEach((events, seat) => {
    const exchange = events.filter(item => item.kind === 'exchange');
    assert.equal(exchange.length, 1);
    assert.equal(exchange[0].card, initial[seat][0]);
    assert.equal(exchange[0].own, true);
  });
});

test('niveles de memoria separan descartes, señales, capacidad y errores', () => {
  const recordings = [id(3), id(7), id(10), id(6)];
  for (const [level, length] of [['L0', 0], ['L1', 2], ['L2', 2], ['L3', 4], ['mem-recent-3', 3]]) {
    const player = make(level);
    recordings.forEach(card => player.observe(event(card), sample));
    const decision = player.decide(sample, 'discard', discard);
    assert.equal(decision.memory, length, level);
  }
  const selective = make('L1');
  selective.observe(event(id(3), 'pass'), sample);
  assert.equal(selective.decide(sample, 'discard', discard).memory, 0);
  selective.observe(event(id(3)), sample);
  const changed = { ...sample, hand: [id(5), id(11, 'copas'), id(12, 'bastos')] };
  selective.observe(event(id(11), 'take'), changed);
  assert.equal(selective.decide(changed, 'discard', discard.slice(1)).memory, 0);
  const clues = make('L2');
  clues.observe(event(id(7), 'reject', false), sample);
  assert.equal(clues.decide(sample, 'discard', discard).evidence, 1);
  const forgetting = make('error-olvido', { forget: 1 });
  forgetting.observe(event(id(3)), sample);
  assert.equal(forgetting.decide(sample, 'discard', discard).memory, 0);
  const falseMem = make('error-falso', { falseRecall: 1 });
  falseMem.observe(event(id(3)), sample);
  assert.equal(falseMem.decide(sample, 'discard', discard).memory, 1);
  for (const policy of ['own', 'rival', 'group']) {
    const player = make(`mem-${policy}-3`);
    for (let card = 0; card < 20; card++) player.observe(event(card, 'reject', false), sample);
    assert.ok(player.decide(sample, 'discard', discard).memory <= 3);
  }
  const critical = make('L4-selectivo').decide(sample, 'discard', discard);
  assert.ok(critical.mode, 'una elección pareja activa la inferencia');
});

test('posterior exacta, evidencia blanda y muestreo reproducible', () => {
  const target = id(3);
  const candidate = [id(4), id(5), id(12, 'copas')];
  const obs = { ...sample, rivalSize: 2 };
  const exact = posterior(obs, candidate, [], [], [target], rng(5));
  assert.equal(exact.mode, 'exact');
  assert.equal(exact.hypotheses, 3);
  assert.equal(exact.probabilities.get(target).use, 1 / 3);
  const rejected = posterior(obs, candidate, [], [target], [target], rng(5));
  assert.ok(rejected.probabilities.get(target).use > 0 && rejected.probabilities.get(target).use < 1 / 3);
  const known = posterior(obs, candidate, candidate.slice(0, 2), [], [target], rng(5));
  assert.equal(known.probabilities.get(target).use, 1);
  const broad = cards.filter(card => card.index !== target).map(card => card.index);
  const estimate = () => posterior(sample, broad, [], [], [target], rng(5));
  assert.equal(estimate().mode, 'sampled');
  assert.equal(estimate().hypotheses, 64);
  assert.deepEqual(estimate(), estimate());
});

test('torneo equilibrado, reproducibilidad en paralelo e IC agrupado', async () => {
  assert.equal(matchupList('torneo').length, 15);
  const options = { games: 100, seed: 88, threshold: 0.02, suite: 'torneo', strategies: levels };
  const one = await runExperiment({ ...options, workers: 1 });
  const multi = await runExperiment({ ...options, workers: 2 });
  assert.deepEqual(one.rows, multi.rows);
  assert.deepEqual(one.comparisons, multi.comparisons);
  assert.equal(one.rows.length, 100);
  const sizes = one.matchups.map(match => match.games);
  assert.equal(Math.max(...sizes) - Math.min(...sizes), 1);
  assert.deepEqual(one.rows.slice(0, 4).map(row => row.rotation), [0, 1, 2, 3]);
  assert.equal(new Set(one.rows.slice(0, 4).map(row => row.seed)).size, 1);
  for (const match of one.matchups) {
    const [a, b] = match.participants;
    assert.equal(a.wins, b.losses);
    assert.equal(a.ties, b.ties);
    assert.equal(a.wins + a.losses + a.ties, match.games);
  }
  const fixed = interval(new Map([[1, { count: 4, sum: 1 }], [2, { count: 4, sum: 1 }]]));
  assert.deepEqual(fixed, { estimate: 0.25, lower: 0.25, upper: 0.25, games: 8, seeds: 2 });
  assert.equal(interval(new Map([[1, { count: 4, sum: 1 }]])).lower, null);
  assert.match(renderReport([one]), /100 partidas de torneo/);
});
