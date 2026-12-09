import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decisionKey, play } from './engine.mjs';
import { createOracle } from './oracle.mjs';
import { generators } from './random.mjs';
import { attaches, cards, choices, countMeldedCards } from './rules.mjs';
import { createStrategy, strategies } from './strategy.mjs';

export function archiveCsv(text) {
  return text.trim().split('\n').slice(1).map(line => {
    const [seed, rotation, winner, turns, a, b] = line.replaceAll('"', '').split(',');
    return { seed: Number(seed), rotation: Number(rotation), winner: winner === '' ? null : Number(winner),
      turns: Number(turns), ids: [a, b] };
  });
}

const outcome = (winner, seat) => winner === null ? 0.5 : Number(winner === seat);
const sameGame = (base, row) => base.winner === (row.winner === null ? null : row.winner ^ (row.rotation % 2));

export function phaseTwoReplay({ seed, rotation, ids, prng, observers, intervention }) {
  const swapped = rotation % 2;
  const randomFactory = generators[prng];
  const seatSeeds = [0, 1].map(seat => createHash('sha256')
    .update(`conquian-strategy:${seed}:${seat}`).digest().readUInt32LE());
  const players = seatSeeds.map((strategySeed, seat) => {
    const id = ids[seat ^ swapped];
    return id === 'Oracle' ? createOracle(strategySeed, randomFactory) :
      createStrategy(strategies.get(id), strategySeed, randomFactory);
  });
  return play({ seed, first: Math.floor(rotation / 2) ^ swapped, players, randomFactory,
    laboratory: ids.includes('Oracle'), observers, intervention });
}

export function archiveSeed(seed, seat) {
  return createHash('sha256').update(`conquian-strategy:${seed}:${seat}`).digest().readUInt32LE();
}

function observer(policies, callback) {
  const views = [];
  const dead = new Set();
  return {
    views, dead,
    observe(seat, event, obs) {
      views[seat] = obs;
      if (event.kind === 'reject') dead.add(event.card);
      if (policies[seat]?.remembers) policies[seat].observe(event, obs);
    },
    decide(point) {
      callback?.(point, policies[point.seat], views[1 - point.seat]);
    }
  };
}

function describe(action) {
  return { type: action.kind, cards: action.group?.cards.map(card => card.id) ??
    action.updated?.map(card => card.id) ?? (action.card === undefined ? [] : [cards[action.card].id]) };
}

function immediateRisk(card, rival) {
  const rivalScore = countMeldedCards(rival.ownMelds);
  const responses = choices(card, rival.hand, rival.ownMelds);
  return { use: responses.length > 1, win: responses.some(action => rivalScore + action.gain >= 9) };
}

function interventionFor(point, replacement, rival) {
  const action = point.actions[point.original];
  const alternative = point.actions[replacement];
  let kind = point.phase;
  let risks;
  if (point.phase === 'discard') {
    const a = immediateRisk(action.card, rival);
    const b = immediateRisk(alternative.card, rival);
    risks = { original: a, alternative: b };
    const risk = value => Number(value.use) + Number(value.win) * 2;
    kind = risk(a) < risk(b) ? 'pago original de menor riesgo inmediato' :
      risk(a) > risk(b) ? 'pago original de mayor riesgo inmediato' : 'pagos de igual riesgo inmediato';
  } else if (point.phase === 'center') {
    kind = action.kind === 'pass' ? 'pasó en vez de tomar' :
      alternative.kind === 'pass' ? 'tomó en vez de pasar' : 'eligió otra liga o pegado';
  }
  return {
    ordinal: point.ordinal, seat: point.seat, original: point.original, replacement,
    signature: decisionKey(point.obs, point.phase, point.actions),
    detail: { kind, phase: point.phase, turn: point.obs.turn, stock: point.obs.stockSize,
      original: describe(action), alternative: describe(alternative),
      own: countMeldedCards(point.obs.ownMelds), rival: countMeldedCards(point.obs.rivalMelds), risks }
  };
}

function tally(analysis, kind, caseData) {
  analysis.groups[kind] = (analysis.groups[kind] ?? 0) + 1;
  if (caseData && !analysis.examples.some(entry => entry.kind === kind)) analysis.examples.push({ kind, ...caseData });
}

export function tieCause(views, dead) {
  const scores = views.map(view => countMeldedCards(view.ownMelds));
  if (Math.max(...scores) < 8) return Math.max(...scores) === 7 ? 'máximo de siete en mesa' : 'máximo de seis o menos';
  const exposed = new Set(views.flatMap(view => view.ownMelds.flatMap(group => group.cards.map(card => card.index))));
  const outs = new Set();
  views.forEach((view, seat) => {
    if (scores[seat] === 8) cards.forEach(card => {
      if (!exposed.has(card.index) && attaches(card.index, view.ownMelds)) outs.add(card.index);
    });
  });
  if (!outs.size) return 'ocho en mesa sin extensión fuera de las ligas';
  const retired = [...outs].filter(id => dead.has(id)).length;
  const inHands = new Set(views.flatMap(view => view.hand));
  assert.ok([...outs].every(id => dead.has(id) || inHands.has(id)), 'Salida no localizada en un empate con mazo vacío');
  if (retired === outs.size) return 'ocho en mesa con todas las extensiones descartadas';
  if (!retired) return 'ocho en mesa con todas las extensiones en mano rival';
  return 'ocho en mesa con extensiones repartidas entre descarte y mano rival';
}

export function makeTieObserver() {
  return observer([]);
}

export async function auditPhaseTwo(root) {
  const read = name => readFile(new URL(name, root), 'utf8');
  const oracle = { losses: 0, rescued: 0, attempted: 0, groups: {}, examples: [] };
  const history = { cases: 0, groups: {}, examples: [] };
  const ties = { games: 0, groups: {}, examples: [], endings: {} };
  for (const cohort of ['independiente-1', 'independiente-2']) {
    const rows = archiveCsv(await read(`${cohort}-oracle-partidas.csv`)).filter(row => row.winner === 1);
    for (const row of rows) {
      oracle.losses++;
      const seat = row.rotation % 2;
      const opponent = createStrategy(strategies.get('L4'), archiveSeed(row.seed, seat), generators.xoshiro128ss);
      const candidates = [];
      const policies = [];
      policies[seat] = opponent;
      const observers = observer(policies, (point, shadow, rival) => {
        if (point.seat !== seat) return;
        const alt = point.actions.indexOf(shadow.decide(point.obs, point.phase, point.actions).action);
        if (alt !== point.original) candidates.push(interventionFor(point, alt, rival));
      });
      const run = { ...row, prng: 'xoshiro128ss' };
      const base = phaseTwoReplay({ ...run, observers });
      assert.ok(sameGame(base, row), 'La derrota de Oracle debe reproducirse');
      let rescue;
      for (const intervention of candidates) {
        oracle.attempted++;
        const branch = phaseTwoReplay({ ...run, intervention });
        if (outcome(branch.winner, seat) > 0) {
          rescue = { seed: row.seed, rotation: row.rotation, ids: row.ids, cohort, action: intervention,
            original: base.scores, alternative: branch.scores, score: outcome(branch.winner, seat) };
          break;
        }
      }
      if (rescue) {
        oracle.rescued++;
        tally(oracle, rescue.action.detail.kind, rescue);
      } else {
        tally(oracle, candidates.length ? 'ninguna sustitución individual de L4 rescató la partida' :
          'Oracle y L4 coincidieron en todas las decisiones', { ...run, original: base.scores });
      }
    }
  }

  for (const suite of ['torneo', 'memoria']) {
    const archived = JSON.parse(await read(`corregido-${suite}.json`));
    for (const sample of archived.forks.filter(item => item.kind.startsWith('historia/'))) {
      for (const row of sample.cases.filter(item => item.delta < 0)) {
        history.cases++;
        const profile = sample.kind.split('/')[1];
        const policy = createStrategy(strategies.get(profile), archiveSeed(row.seed, row.seat), generators.mulberry32);
        const policies = [];
        policies[row.seat] = policy;
        let intervention;
        const observers = observer(policies, (point, shadow, rival) => {
          if (point.ordinal !== row.decision) return;
          const measured = shadow.measure(point.obs, point.phase, point.actions);
          assert.equal(measured.index, point.original);
          intervention = interventionFor(point, measured.withoutHistory, rival);
        });
        const run = { ...row, prng: 'mulberry32' };
        const base = phaseTwoReplay({ ...run, observers });
        assert.ok(intervention && intervention.replacement !== intervention.original);
        const branch = phaseTwoReplay({ ...run, intervention });
        assert.equal(outcome(base.winner, row.seat), row.withAction);
        assert.equal(outcome(branch.winner, row.seat), row.withoutAction);
        tally(history, intervention.detail.kind, { suite, profile, seed: row.seed, rotation: row.rotation,
          ids: row.ids, action: intervention, original: base.scores, alternative: branch.scores,
          originalResult: row.withAction, alternativeResult: row.withoutAction });
      }
    }
  }

  const rows = archiveCsv(await read('corregido-torneo-partidas.csv')).filter(row => row.winner === null);
  for (const row of rows) {
    const observers = observer([]);
    const base = phaseTwoReplay({ ...row, prng: 'mulberry32', observers });
    assert.ok(sameGame(base, row), 'El empate previo debe reproducirse');
    ties.games++;
    ties.endings[base.end] = (ties.endings[base.end] ?? 0) + 1;
    tally(ties, tieCause(observers.views, observers.dead), { ...row, scores: base.scores, ending: base.end });
  }
  return { oracle, history, ties };
}
