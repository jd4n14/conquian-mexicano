import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { play, decisionKey } from './engine.mjs';
import { createOracle } from './oracle.mjs';
import { createEvaluator, strategies } from './strategy.mjs';
import { chooseRollout, planner, rolloutValues } from './rollout.mjs';
import { generators } from './random.mjs';
import { countMeldedCards } from './rules.mjs';
import { makeTieObserver, tieCause } from './phase3-audit.mjs';

const randomFactory = generators.xoshiro128ss;
export const profiles = ['H0', 'H5', 'HT', 'HO', 'P0', 'P5', 'PT', 'PO'];
export const primary = [
  { key: 'planificación con memoria completa', terms: { PT: 1, HT: -1 } },
  { key: 'memoria completa con planificación', terms: { PT: 1, P0: -1 } },
  { key: 'interacción planificación × memoria', terms: { PT: 1, P0: -1, HT: -1, H0: 1 } }
];
export const secondary = [
  { key: 'memoria completa con heurística', terms: { HT: 1, H0: -1 } },
  { key: 'cinco descartes con planificación', terms: { P5: 1, P0: -1 } },
  { key: 'cinco descartes con heurística', terms: { H5: 1, H0: -1 } },
  { key: 'planificación con Oracle', terms: { PO: 1, HO: -1 } },
  { key: 'mano rival exacta con planificación', terms: { PO: 1, PT: -1 } },
  { key: 'mano rival exacta con heurística', terms: { HO: 1, HT: -1 } }
];

const critical = (df, z) => z + (z ** 3 + z) / (4 * df) +
  (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);

export function certainty(values, z = 1.95996398454) {
  const n = values.length;
  assert.ok(n > 1);
  const estimate = values.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - estimate) ** 2, 0) / (n - 1));
  const radius = critical(n - 1, z) * sd / Math.sqrt(n);
  return { n, estimate, sd, radius, lower: estimate - radius, upper: estimate + radius };
}

export function seedFor(...labels) {
  return createHash('sha256').update(['conquian', 'fase3', ...labels].join('/')).digest().readUInt32LE();
}

export function makeDeals(stage, size) {
  return Array.from({ length: size }, (_, index) => ({ stage, index, seed: seedFor('mazo', stage, index) }));
}

function config(length) {
  if (length === 'O') return { ...strategies.get('L4'), inference: 'off' };
  const capacity = length === 'T' ? Infinity : Number(length);
  return { ...strategies.get('L3'), memory: capacity ? 'recent' : 'none', capacity, signals: false };
}

export const scoreOf = (result, seat) => result.winner === null ? 0.5 : Number(result.winner === seat);

function policies(deal, rotation, id, samples) {
  const focal = rotation % 2;
  const tokens = [0, 1].map(seat => seedFor('estrategia', deal.stage, deal.index, seat));
  const opponent = createEvaluator(strategies.get('L3'), tokens[1 - focal], randomFactory);
  const [type, memory] = id;
  const policy = base => type === 'P' ? planner(base, tokens[focal], samples) : base;
  const player = memory === 'O' ? createOracle(tokens[focal], randomFactory, policy) :
    policy(createEvaluator(config(memory), tokens[focal], randomFactory));
  const players = [opponent, opponent];
  players[focal] = player;
  return { players, focal };
}

function run(deal, rotation, id, samples, extra) {
  const { players, focal } = policies(deal, rotation, id, samples);
  const game = play({ seed: deal.seed, first: Math.floor(rotation / 2) ^ focal, players,
    randomFactory, laboratory: id.endsWith('O'), ...extra });
  return { ...game, focal };
}

function calibrationPoint(deal, id) {
  const [, memory] = id;
  const shadow = createEvaluator(config(memory), seedFor('observador', deal.stage, deal.index), randomFactory);
  const views = [];
  let selected;
  const observers = {
    observe(seat, event, obs) {
      views[seat] = obs;
      if (seat === 0 && shadow.remembers) shadow.observe(event, obs);
    },
    decide(point) {
      const { ordinal, seat, phase, obs, actions } = point;
      if (seat !== 0 || phase === 'exchange' || (phase === 'center' &&
          actions.some(action => countMeldedCards(obs.ownMelds) + action.gain >= 9))) return;
      const priority = seedFor('punto', deal.stage, deal.index, id, ordinal);
      if (selected && selected.priority <= priority) return;
      selected = { ...point, priority, belief: shadow.belief(),
        exactHand: memory === 'O' ? [...views[1].hand] : undefined };
    }
  };
  const result = run(deal, 0, id, 0, { observers });
  return { result, selected };
}

function comparePoint(deal, id, sizes, evaluationSamples) {
  const { result, selected } = calibrationPoint(deal, id);
  if (!selected) return null;
  const { obs, phase, actions, belief, exactHand, original } = selected;
  // Use the same selection seed as a deployed planner, and a separate seed for
  // independent scoring of the selected and heuristic actions.
  const selectionSeed = seedFor('estrategia', deal.stage, deal.index, 0);
  const evaluationSeed = seedFor('valor independiente', deal.stage, deal.index, id);
  const settings = { obs, phase, actions, belief, exactHand };
  const heldOut = rolloutValues({ ...settings, samples: evaluationSamples, seed: evaluationSeed });
  return {
    deal: deal.seed, id, phase, options: actions.length, ordinal: selected.ordinal, heuristic: original,
    heuristicValue: heldOut[original],
    choices: sizes.map(samples => {
      const train = rolloutValues({ ...settings, samples, seed: selectionSeed });
      const index = chooseRollout(train, original);
      let outcomeChange = null;
      if (deal.stage === 'validacion') {
        if (index === original) outcomeChange = 0;
        else {
          const intervention = { ordinal: selected.ordinal, seat: 0, original, replacement: index,
            signature: decisionKey(obs, phase, actions) };
          const branch = run(deal, 0, id, samples, { intervention });
          outcomeChange = scoreOf(branch, 0) - scoreOf(result, 0);
        }
      }
      return { samples, index, value: heldOut[index], outcomeChange };
    })
  };
}

function evaluate(deal, samples, verify) {
  const rows = [];
  const histogram = {};
  for (const id of profiles) {
    const distribution = histogram[id] = {};
    for (let rotation = 0; rotation < 4; rotation++) {
      const observer = makeTieObserver();
      const result = run(deal, rotation, id, samples, { verify, observers: observer });
      const stats = result.statistics[result.focal];
      for (const [bucket, count] of Object.entries(stats.hist)) distribution[bucket] = (distribution[bucket] ?? 0) + count;
      rows.push({ deal: deal.seed, index: deal.index, rotation, id, score: scoreOf(result, result.focal),
        turns: result.turns, own: result.scores[result.focal], rival: result.scores[1 - result.focal],
        ending: result.end, tieCause: result.winner === null ? tieCause(observer.views, observer.dead) : null,
        decisions: stats.decisions, planned: stats.planned, rollouts: stats.rollouts, nanos: stats.nanos });
    }
  }
  return { rows, histogram };
}

function process(task) {
  if (task.kind === 'evaluate') return evaluate(task.deal, task.samples, task.verify);
  return ['H0', 'H5', 'HT', 'HO'].map(id => comparePoint(task.deal, id, task.sizes, task.evaluationSamples)).filter(Boolean);
}

export async function runTasks(tasks, workers) {
  if (workers === 1) return tasks.map(process);
  const blocks = Array.from({ length: Math.min(workers, tasks.length) }, () => []);
  tasks.forEach((task, index) => blocks[index % blocks.length].push([index, task]));
  const runs = await Promise.all(blocks.map(block => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: block, execArgv: [] });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', status => {
      if (status) reject(new Error(`Falló un trabajador de fase 3 (${status})`));
    });
  })));
  return runs.flat().sort(([a], [b]) => a - b).map(([, result]) => result);
}

export function contrastScores(results, specification) {
  return results.map(({ rows }) => rows.reduce((total, row) =>
    total + row.score * (specification.terms[row.id] ?? 0) / 4, 0));
}

export function summarize(results) {
  const rows = results.flatMap(result => result.rows);
  return profiles.map(id => {
    const selected = rows.filter(row => row.id === id);
    const histogram = {};
    results.forEach(result => Object.entries(result.histogram[id]).forEach(([bucket, n]) => {
      histogram[bucket] = (histogram[bucket] ?? 0) + n;
    }));
    const sum = key => selected.reduce((total, row) => total + row[key], 0);
    const decisions = sum('decisions');
    const percentile = q => {
      let cumulative = 0;
      for (const [bucket, n] of Object.entries(histogram)) {
        cumulative += n;
        if (cumulative >= q * decisions) return 2 ** ((Number(bucket) + 0.5) / 8) / 1e6;
      }
      return null;
    };
    const tieCauses = {};
    for (const row of selected) {
      if (row.tieCause) tieCauses[row.tieCause] = (tieCauses[row.tieCause] ?? 0) + 1;
    }
    return { id, games: selected.length, score: sum('score') / selected.length,
      wins: selected.filter(row => row.score === 1).length, ties: selected.filter(row => row.score === 0.5).length,
      losses: selected.filter(row => row.score === 0).length, tieCauses, turns: sum('turns') / selected.length,
      time: sum('nanos') / decisions / 1e6, p95: percentile(0.95), planned: sum('planned'), rollouts: sum('rollouts') };
  });
}

if (parentPort) parentPort.postMessage(workerData.map(([index, task]) => [index, process(task)]));
