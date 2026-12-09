import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { attaches, cards, choices, countMeldedCards, deal, mergeAdjacentRuns, rng } from './rules.mjs';
import { levels } from './experiment.mjs';
import { createStrategy, strategies } from './strategy.mjs';

const ids = [...levels, 'L4-selectivo'];
const results = new URL('../results/', import.meta.url);
const archived = name => readFileSync(new URL(name, results), 'utf8');
const key = action => JSON.stringify(action?.card ?? action?.group?.cards.map(card => card.index) ??
  action?.updated?.map(card => card.index) ?? action?.kind);
const percent = (count, total) => 100 * count / total;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function rowsFor(suite) {
  // The archived individual CSV has seven columns, with no embedded commas.
  return archived(`${suite}-partidas.csv`).trim().split('\n').slice(1).map(line => {
    const [seed, rotation, winner, turns, a, b, first] = line.replaceAll('"', '').split(',');
    return { seed: Number(seed), rotation: Number(rotation), turns: Number(turns), a, b, first,
      winner: winner === '' ? null : Number(winner) };
  });
}

function overlap(rows, reference, candidate, opponent) {
  function resultsAgainst(id) {
    const records = new Map();
    for (const row of rows) {
      if (!(row.a === id && row.b === opponent || row.a === opponent && row.b === id)) continue;
      const participant = row.a === id ? 0 : 1;
      const seat = (row.rotation % 2) ^ participant;
      const started = Number(row.first === (participant === 0 ? 'a' : 'b'));
      records.set(`${row.seed}/${seat}/${started}`, row.winner === null ? 'tie' : row.winner === participant ? 'win' : 'loss');
    }
    return records;
  }
  const left = resultsAgainst(reference);
  let paired = 0;
  let changed = 0;
  for (const [scenario, result] of resultsAgainst(candidate)) {
    if (!left.has(scenario)) continue;
    paired++;
    changed += Number(left.get(scenario) !== result);
  }
  return { paired, changed };
}

function inspectRows(rows) {
  const unique = [...new Set(rows.map(row => row.seed))];
  const permutations = new Set(unique.map(seed => deal(rng(seed)).join(',')));
  const ties = rows.filter(row => row.winner === null);
  const histogram = list => Object.fromEntries([...new Set(list)].sort((a, b) => a - b)
    .map(key => [key, list.filter(value => value === key).length]));
  const matchups = new Map();
  for (const row of rows) {
    const name = `${row.a}/${row.b}`;
    const groups = matchups.get(name) ?? new Map();
    matchups.set(name, groups);
    const rotations = groups.get(row.seed) ?? [];
    groups.set(row.seed, rotations);
    rotations.push(row.rotation);
  }
  for (const groups of matchups.values()) {
    for (const rotations of groups.values()) {
      assert.deepEqual(rotations, Array.from({ length: rotations.length }, (_, i) => i));
    }
  }
  return {
    games: rows.length, seedCount: unique.length, permutations: permutations.size,
    ties: ties.length, tiePercent: percent(ties.length, rows.length),
    tiesByTurns: histogram(ties.map(row => row.turns)),
    winsByTurns: histogram(rows.filter(row => row.winner !== null).map(row => row.turns))
  };
}

function auditTrace(record) {
  const hands = [0, 1].map(seat => {
    const first = record.events.find(event => event.kind === 'decision' && event.seat === seat);
    assert.ok(first, 'Falta la primera mano observable en la traza');
    return [...first.hand];
  });
  const melds = [[], []];
  const pending = [];
  const dead = new Set();
  const archivedIds = [0, 1].map(seat => record.ids[seat ^ record.swapped]);
  const alternatives = [0, 1].map(seat => {
    const seed = createHash('sha256').update(`conquian-strategy:${record.seed}:${seat}`).digest().readUInt32LE();
    return new Map(ids.map(id => [id, createStrategy({ ...strategies.get(id), archivedEvaluator: true }, seed)]));
  });
  let stockSize = 24;
  let center = null;
  let source = null;
  const decisions = [];
  const history = [[], []];

  function observation(seat, turn) {
    // Only the focal hand and two public boards enter a decision.
    const copy = groups => groups.map(group => ({ type: group.type, cards: [...group.cards] }));
    return { hand: [...hands[seat]], ownMelds: copy(melds[seat]), rivalMelds: copy(melds[1 - seat]),
      rivalSize: hands[1 - seat].length, stockSize, center, source, turn };
  }

  for (const entry of record.events) {
    const { kind, card, seat, turn } = entry;
    if (kind === 'decision') {
      const obs = observation(seat, turn);
      assert.deepEqual([obs.hand, obs.center, obs.source, obs.stockSize, countMeldedCards(obs.ownMelds),
        countMeldedCards(obs.rivalMelds)], [entry.hand, entry.center, entry.source, entry.stock, entry.own, entry.rival]);
      const actions = entry.phase === 'center' ? choices(center, obs.hand, obs.ownMelds) :
        entry.phase === 'discard' ? obs.hand.map(card => ({ kind: 'discard', card })) :
          [{ kind: 'hang' }, { kind: 'allow' }];
      assert.equal(actions.length, entry.options);
      const variants = Object.fromEntries([...alternatives[seat]].map(([id, policy]) => {
        const decision = policy.decide(obs, entry.phase, actions);
        return [id, { action: JSON.parse(key(decision.action)), memory: decision.memory ?? 0 }];
      }));
      assert.deepEqual(variants[archivedIds[seat]].action, entry.chosen, 'La decisión original debe reproducirse');
      if (entry.phase === 'center') pending[seat] = actions.find(action => key(action) === JSON.stringify(entry.chosen));
      decisions.push({ seat, turn, phase: entry.phase, variants, options: actions.length,
        information: JSON.stringify([record.seed, seat, entry.phase, obs, history[seat]]) });
      continue;
    }

    if (kind === 'draw' || kind === 'discard') {
      center = card;
      source = kind;
      if (kind === 'draw') stockSize--;
      else {
        const index = hands[seat].indexOf(card);
        assert.ok(index >= 0);
        hands[seat].splice(index, 1);
      }
    } else if (kind === 'pass') source = 'pass';
    else if (kind === 'take' || kind === 'reject') {
      assert.equal(card, center);
      if (kind === 'reject') dead.add(card);
      if (kind === 'take') {
        const plan = pending[seat];
        assert.ok(plan, 'Toda toma tiene un punto de decisión registrado');
        const action = plan.kind === 'pass' ? choices(card, hands[seat], melds[seat])
          .find(choice => choice.kind === 'attach') : plan;
        assert.ok(action, 'Falta una acción legal para la toma archivada');
        if (action.kind === 'meld') {
          hands[seat] = hands[seat].filter(id => !action.group.needs.includes(id));
          melds[seat].push({ type: action.group.type, cards: [...action.group.cards] });
        } else {
          melds[seat][action.index].cards = [...action.updated];
        }
        mergeAdjacentRuns(melds[seat]);
      }
      center = null;
      source = null;
    } else assert.equal(kind, 'hang', 'La corrida preliminar omitió el cambio');
    for (const target of [0, 1]) {
      const event = { kind, card, turn, own: seat === target };
      const obs = observation(target, turn);
      history[target].push(event);
      for (const strategy of alternatives[target].values()) {
        if (strategy.remembers) strategy.observe(event, obs);
      }
    }
  }
  const outs = melds.map((board, seat) => cards.filter(card => attaches(card.index, board)).map(card => ({
    card: card.id, location: dead.has(card.index) ? 'discarded' : hands[1 - seat].includes(card.index) ? 'rival-hand' :
      melds[1 - seat].some(group => group.cards.includes(card)) ? 'rival-board' :
      board.some(group => group.cards.includes(card)) ? 'own-board' : 'other'
  })));
  return { decisions, stockSize, scores: melds.map(countMeldedCards), hands: hands.map(hand => hand.length), outs };
}

function signature({ seed, first, events }) {
  return JSON.stringify([seed, first, events.map(event => {
    const { kind, phase, seat, turn, center, card, chosen, hand } = event;
    return [kind, phase, seat, turn, center, card, chosen, hand];
  })]);
}

const tournament = JSON.parse(archived('torneo.json'));
const memory = JSON.parse(archived('memoria.json'));
const tournamentRows = rowsFor('torneo');
const memoryRows = rowsFor('memoria');
const source = [...tournament.examples, ...memory.examples];
const verified = source.map(auditTrace);
const distinct = new Map(source.map((record, index) => [signature(record), verified[index]]));
const states = new Map([...distinct.values()].flatMap(trace =>
  trace.decisions.map(({ information, ...decision }) => [information, decision])));
const decisions = [...states.values()];
const differences = ids.slice(1).map((candidate, i) => {
  const reference = ids[i];
  const changed = decisions.filter(({ variants }) => !same(variants[candidate].action, variants[reference].action));
  return { reference, candidate, changed: changed.length, total: decisions.length,
    byPhase: changed.map(({ phase, turn, seat }) => ({ phase, turn, seat })) };
});
const outcomes = levels.slice(1).map((candidate, i) => {
  const reference = levels[i];
  const counts = levels.map(opponent => overlap(tournamentRows, reference, candidate, opponent));
  return { reference, candidate, paired: counts.reduce((sum, count) => sum + count.paired, 0),
    changed: counts.reduce((sum, count) => sum + count.changed, 0) };
});
const seeds = {
  torneo: inspectRows(tournamentRows),
  memoria: inspectRows(memoryRows),
  shared: new Set(memoryRows.map(row => row.seed).filter(seed => tournamentRows.some(row => row.seed === seed))).size
};
const memoryCounts = tournament.strategies.map(({ id, history, stats }) => ({
  id, recorded: stats.memory, calls: stats.decisions, history, revised: stats.revisions,
  inference: stats.exact + stats.sampled, stranded: stats.stranded, payments: stats.discarded
}));
console.log(JSON.stringify({ seeds, memoryCounts, outcomes,
  archive: { total: source.length, trajectories: distinct.size, states: decisions.length,
    seedCount: new Set(source.map(record => record.seed)).size,
    end: [...distinct.values()].map(({ stockSize, scores, hands, outs }) => ({ stockSize, scores, hands, outs })),
    differences, decisions }
}, null, 2));
