import test from 'node:test';
import assert from 'node:assert/strict';
import browserRules from '../game.js';
import { assertState, observe } from './engine.mjs';
import { cards, choices, countMeldedCards, deal, pairs, rng } from './rules.mjs';
import { createStrategy, strategies } from './strategy.mjs';

const levels = ['L0', 'L1', 'L2', 'L3', 'L4', 'L4-selectivo'];
const byId = name => cards.find(card => card.id === name);
const run = (suit, ranks) => ({ type: 'run', cards: ranks.map(rank => byId(`${rank}_${suit}`)) });
const discard = hand => hand.map(card => ({ kind: 'discard', card }));
const make = id => createStrategy(strategies.get(id), 15);

function fixture(retired) {
  const hands = [[byId('4_espadas').index, byId('6_espadas').index,
    byId('5_bastos').index, byId('7_bastos').index]];
  const melds = [[run('oros', [1, 2, 3, 4, 5])], [run('copas', [1, 2, 3])]];
  const visible = new Set([...hands[0], ...melds.flat().flatMap(meld => meld.cards.map(card => card.index))]);
  const spare = cards.map(card => card.index).filter(id => !visible.has(id) && id !== retired);
  hands.push(spare.splice(0, 5));
  const state = { hands, melds, stock: spare, center: null, source: null, dead: [retired], turns: 7 };
  assertState(state);
  return state;
}

const critical = byId('5_espadas').index;
const irrelevant = byId('12_bastos').index;
const isSwords = index => cards[index].suit === 'espadas';
const recorded = (card, kind = 'reject') => ({ kind, own: true, turn: 6, card });

test('un rechazo definitivo cambia el pago y conserva la única pareja viable', () => {
  const obs = observe(fixture(critical), 0);
  const actions = discard(obs.hand);
  const pair = ['4_espadas', '6_espadas'].map(name => byId(name).index);
  assert.deepEqual(cards.filter(card => pairs[card.index].some(group => pair.every(id => group.includes(id))))
    .map(card => card.index), [critical]);
  const expected = [
    ['7_bastos', '7_bastos'], ['7_bastos', '6_espadas'], ['5_bastos', '4_espadas'],
    ['5_bastos', '4_espadas'], ['5_bastos', '6_espadas'], ['5_bastos', '6_espadas']
  ];

  levels.forEach((id, index) => {
    const unrecorded = make(id).decide(obs, 'discard', actions);
    const withHistory = make(id);
    withHistory.observe(recorded(critical), obs);
    const informed = withHistory.decide(obs, 'discard', actions);
    assert.deepEqual([unrecorded.action.card, informed.action.card].map(card => cards[card].id), expected[index], id);
    if (id === 'L0') assert.equal(informed.memory, 0);
    else {
      assert.equal(informed.memory, 1, id);
      assert.ok(isSwords(informed.action.card), id);
    }
  });
});

test('L1 distingue un pase, un rechazo irrelevante y la pérdida de la última salida', () => {
  const live = observe(fixture(irrelevant), 0);
  const blocked = observe(fixture(critical), 0);
  assert.deepEqual(live, blocked);

  const first = make('L1');
  first.observe(recorded(irrelevant), live);
  const same = first.decide(live, 'discard', discard(live.hand));
  assert.equal(same.memory, 0);
  assert.equal(cards[same.action.card].id, '7_bastos');

  const second = make('L1');
  const pending = { ...blocked, center: critical, source: 'pass', turn: 6 };
  second.observe(recorded(critical, 'pass'), pending);
  assert.equal(cards[second.decide(blocked, 'discard', discard(blocked.hand)).action.card].id, '7_bastos');
  second.observe(recorded(critical), blocked);
  assert.equal(cards[second.decide(blocked, 'discard', discard(blocked.hand)).action.card].id, '6_espadas');

  const afterPay = { ...blocked, hand: blocked.hand.filter(index => index !== byId('6_espadas').index) };
  second.observe(recorded(byId('6_espadas').index, 'discard'), afterPay);
  assert.equal(second.decide(afterPay, 'discard', discard(afterPay.hand)).memory, 0);
});

test('todos los niveles aprovechan una novena carta visible que gana de inmediato', () => {
  const ownMelds = [run('oros', [1, 2, 3, 4]), run('copas', [1, 2, 3, 4])];
  const center = byId('5_oros').index;
  const state = { hand: [], ownMelds, center, source: 'draw', rivalMelds: [run('bastos', [1, 2, 3])],
    rivalSize: 5, stockSize: 0, turn: 27 };
  const actions = choices(center, state.hand, ownMelds);
  assert.deepEqual(actions.map(action => action.kind), ['attach', 'pass']);
  for (const id of levels) assert.equal(make(id).decide(state, 'center', actions).action.kind, 'attach', id);
});

test('regresión terminal: todos prefieren tablas seguras cuando pasar puede perder', () => {
  const center = byId('6_espadas').index;
  const hands = [['1_oros', '2_oros', '1_copas', '2_copas', '6_bastos'],
    ['7_espadas', '10_espadas']].map(hand => hand.map(name => byId(name).index));
  const melds = [[run('espadas', [3, 4, 5])], [run('oros', [3, 4, 5]), run('bastos', [10, 11, 12])]];
  const inPlay = new Set([center, ...hands.flat(), ...melds.flat().flatMap(meld => meld.cards.map(card => card.index))]);
  const state = { hands, melds, center, stock: [], source: 'draw', turns: 26,
    dead: cards.filter(card => !inPlay.has(card.index)).map(card => card.index) };
  assertState(state);
  const obs = observe(state, 0);
  const options = choices(center, obs.hand, obs.ownMelds);
  assert.deepEqual(options.map(action => action.kind), ['attach', 'pass']);

  // Pegar deja cuatro ligadas y tablas porque el mazo ya se agotó.
  const attachScore = countMeldedCards(state.melds[0]) + options[0].gain;
  assert.equal(attachScore, 4);
  // Si se pasa, la corrida rival 6–7–10 termina la partida con nueve ligadas.
  const rival = choices(center, state.hands[1], state.melds[1]).find(action => action.kind === 'meld');
  assert.ok(rival);
  assert.equal(countMeldedCards(state.melds[1]) + rival.gain, 9);
  assert.deepEqual(levels.map(id => make(id).decide(obs, 'center', options).action.kind),
    levels.map(() => 'attach'));
});

test('una mano rival y un mazo distintos con el mismo historial no alteran ninguna decisión', () => {
  const original = fixture(critical);
  const modified = structuredClone(original);
  [modified.hands[1][0], modified.stock[0]] = [modified.stock[0], modified.hands[1][0]];
  modified.stock.reverse();
  assertState(modified);
  const obs = observe(original, 0);
  const alt = observe(modified, 0);
  assert.deepEqual(obs, alt);
  const actions = discard(obs.hand);
  for (const id of levels) {
    const a = make(id);
    const b = make(id);
    a.observe(recorded(critical), obs);
    b.observe(recorded(critical), alt);
    assert.deepEqual(a.decide(obs, 'discard', actions), b.decide(alt, 'discard', actions), id);
  }
  alt.ownMelds[0].cards.pop();
  assert.equal(modified.melds[0][0].cards.length, 5);
});

test('Fisher–Yates usa 39 extracciones y el juego normal toma Math.random por defecto', t => {
  const original = browserRules.createDeck().map(card => card.id);
  const fractions = Array.from({ length: 39 }, (_, i) => ((i * 47 + 11) % 101) / 101);
  let calls = 0;
  t.mock.method(Math, 'random', () => fractions[calls++]);
  const actual = browserRules.createShuffledDeck().map(card => card.id);
  assert.equal(calls, 39);
  const expected = [...original];
  for (let index = expected.length - 1; index > 0; index--) {
    const other = Math.floor(fractions[39 - index] * (index + 1));
    [expected[index], expected[other]] = [expected[other], expected[index]];
  }
  assert.deepEqual(actual, expected);
  assert.equal(new Set(actual).size, 40);
  assert.deepEqual(deal(rng(83714902)), deal(rng(83714902)));
  assert.notDeepEqual(deal(rng(83714902)), deal(rng(83714903)));
  assert.equal(calls, 39, 'El RNG explícito no usa Math.random');
});

test('el consumo de Monte Carlo en escenarios controlados no modifica el flujo de barajado', () => {
  const root = 83714902;
  const stock = rng(root);
  const control = rng(root);
  assert.equal(stock(), control());
  const obs = observe(fixture(critical), 0);
  const strategy = make('L4');
  strategy.observe(recorded(critical), obs);
  for (let offset = 0; offset < 10; offset++) {
    const decision = strategy.decide({ ...obs, turn: obs.turn + offset }, 'discard', discard(obs.hand));
    assert.equal(decision.mode, 'sampled');
  }
  assert.deepEqual(deal(stock), deal(control));
});
