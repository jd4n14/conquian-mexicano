import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { play } from './engine.mjs';
import { generators, uniformInteger } from './random.mjs';
import { createOracle } from './oracle.mjs';
import { counterfactual, newTelemetry, sampleAcrossGames } from './counterfactual.mjs';
import { capacities, createStrategy, memoryId, policies, strategies } from './strategy.mjs';

export const levels = ['L0', 'L1', 'L2', 'L3', 'L4'];
export const scales = { smoke: 100, preliminar: 10000, completo: 100000 };
const controls = ['L0', 'L3'];
const ablations = ['sin-descartes', 'sin-observacion', 'sin-probabilidades', 'solo-descartes'];
const errors = ['error-olvido', 'error-falso', 'error-ambos'];
const memoryVariants = policies.flatMap(policy => capacities.map(n => memoryId(policy, n)));
export const workersDefault = Math.min(4, availableParallelism());

export function matchupList(suite, selected = levels) {
  if (suite === 'oracle') return levels.map(id => ['Oracle', id]);
  if (suite === 'torneo') return selected.flatMap((id, i) => selected.slice(i).map(peer => [id, peer]));
  if (suite === 'memoria') return [...new Set(['L3', 'L4', 'L4-selectivo', ...ablations, ...errors, ...memoryVariants])]
    .flatMap(id => controls.map(control => [id, control]));
  throw new Error(`Experimento desconocido: ${suite}`);
}

function runMatch(task) {
  const { ids, games, seeds, exchange, forget, falseRecall } = task;
  const randomFactory = generators[task.prng ?? 'mulberry32'];
  const telemetry = task.counterfactual ? newTelemetry() : null;
  const samples = new Map();
  const endings = {};
  const laboratory = task.suite === 'oracle';
  const createPlayers = (swapped, strategySeeds) => [0, 1].map(seat => {
    const index = seat ^ swapped;
    if (laboratory && ids[index] === 'Oracle') return createOracle(strategySeeds[seat], randomFactory);
    return createStrategy(prepared[index], strategySeeds[seat], randomFactory);
  });
  const totals = [newTotals(), newTotals()];
  const bySeat = Array.from({ length: 2 }, newOutcome);
  const rows = [];
  const prepared = ids.map(id => {
    const config = strategies.get(id);
    return {
      ...config,
      forget: config?.forget === undefined ? 0 : forget ?? config.forget,
      falseRecall: config?.falseRecall === undefined ? 0 : falseRecall ?? config.falseRecall
    };
  });
  let example;
  let changedExample;
  for (let game = 0; game < games; game++) {
    const seed = seeds[Math.floor(game / 4)];
    const rotation = game % 4;
    const swapped = rotation % 2;
    const first = Math.floor(rotation / 2) ^ swapped;
    const strategySeeds = [0, 1].map(seat => createHash('sha256')
      .update(`conquian-strategy:${seed}:${seat}`).digest().readUInt32LE());
    const identity = `${ids.join('/')}/${seed}/${rotation}`;
    const observers = telemetry && counterfactual({
      seeds: strategySeeds, occupied: [ids[swapped], ids[1 ^ swapped]], randomFactory, totals: telemetry,
      identity, sampleForks: task.forksPerMatch > 0
    });
    const run = { seed, first, exchange, randomFactory, laboratory };
    const result = play({ ...run, players: createPlayers(swapped, strategySeeds), observers });
    endings[result.end] = (endings[result.end] || 0) + 1;
    if (observers && task.forksPerMatch > 0) {
      sampleAcrossGames(samples, observers.candidates, { identity, seed, rotation, first, swapped, strategySeeds,
        winner: result.winner }, task.forksPerMatch);
    }
    const winner = result.winner === null ? null : result.winner ^ swapped;
    rows.push({ seed, rotation, winner, turns: result.turns });
    result.statistics.forEach((stats, seat) => addStats(totals[seat ^ swapped], stats));
    addOutcome(bySeat[0], result.winner === 0 ? 1 : result.winner === null ? 0.5 : 0);
    addOutcome(bySeat[1], result.winner === first ? 1 : result.winner === null ? 0.5 : 0);
    if (!example || !changedExample && result.statistics.some(stats => stats.revisions)) {
      const replay = play({
        ...run, trace: true, verify: true, players: createPlayers(swapped, strategySeeds)
      });
      if (replay.winner !== result.winner) throw new Error('La repetición no coincide con el resultado');
      const record = { seed, first, swapped, winner, turns: result.turns, ids, events: replay.events };
      if (!example) example = record;
      if (!changedExample && result.statistics.some(stats => stats.revisions)) changedExample = record;
    }
  }
  const forks = [];
  const replayed = new Map();
  for (const [kind, sample] of samples) {
    const cases = sample.cases.map(({ point, context }) => {
      const { seed, first, rotation, swapped, strategySeeds, winner } = context;
      const key = `${seed}/${rotation}/${point.ordinal}/${point.replacement}`;
      if (!replayed.has(key)) {
        const replay = play({ seed, first, exchange, randomFactory, laboratory, verify: true,
          players: createPlayers(swapped, strategySeeds), intervention: point });
        replayed.set(key, replay.winner);
      }
      const withAction = score(winner, point.seat);
      const withoutAction = score(replayed.get(key), point.seat);
      return { seed, rotation, seat: point.seat, decision: point.ordinal, phase: point.phase,
        withAction, withoutAction, delta: withAction - withoutAction };
    });
    forks.push({ kind, eligible: sample.eligible, cases });
  }
  return { ids, games, totals, rows, bySeat, example, changedExample, telemetry, forks, endings };
}

function newTotals() {
  return { hist: {}, contexts: {} };
}

function addStats(total, stats) {
  for (const [key, value] of Object.entries(stats)) {
    if (key === 'hist') {
      for (const [bucket, count] of Object.entries(value)) total.hist[bucket] = (total.hist[bucket] || 0) + count;
    } else if (key === 'contexts') {
      for (const [name, context] of Object.entries(value)) {
        const current = total.contexts[name] ??= { calls: 0, changed: 0 };
        current.calls += context.calls;
        current.changed += context.changed;
      }
    } else {
      total[key] = (total[key] || 0) + value;
    }
  }
}

function newOutcome() {
  return { wins: 0, losses: 0, ties: 0 };
}

function addOutcome(outcome, score) {
  const key = score === 1 ? 'wins' : score === 0 ? 'losses' : 'ties';
  outcome[key]++;
}

export function interval(clusters) {
  const blocks = [...clusters.values()];
  const count = blocks.reduce((n, block) => n + block.count, 0);
  if (!count) return { estimate: null, lower: null, upper: null, seeds: 0, games: 0 };
  const estimate = blocks.reduce((sum, block) => sum + block.sum, 0) / count;
  const df = blocks.length - 1;
  const squared = blocks.reduce((sum, block) => sum + (block.sum - block.count * estimate) ** 2, 0);
  // Cornish–Fisher approximation of the two-sided Student t critical value.
  // A single deal cannot estimate the variance between deals.
  const critical = [0, 12.706, 4.303, 3.182, 2.776, 2.571][df] ??
    (1.96 + 2.372 / df + 2.822 / df ** 2);
  const margin = df > 0 ? critical * Math.sqrt(blocks.length / df * squared) / count : null;
  return { estimate, lower: margin === null ? null : estimate - margin,
    upper: margin === null ? null : estimate + margin, seeds: blocks.length, games: count };
}

function pushCluster(clusters, seed, value) {
  const block = clusters.get(seed) ?? { count: 0, sum: 0, differs: false };
  block.count++;
  block.differs ||= value !== 0;
  block.sum += value;
  clusters.set(seed, block);
}

function bounded(result, minimum, maximum) {
  return { ...result, lower: result.lower === null ? null : Math.max(minimum, result.lower),
    upper: result.upper === null ? null : Math.min(maximum, result.upper) };
}

function score(winner, participant) {
  return winner === null ? 0.5 : Number(winner === participant);
}

function accumulator() {
  return { ...newOutcome(), played: 0, turns: 0, performance: new Map(),
    winRate: new Map(), lossRate: new Map(), tieRate: new Map(), stats: newTotals() };
}

function addGame(summary, row, participant) {
  const value = score(row.winner, participant);
  addOutcome(summary, value);
  summary.played++;
  summary.turns += row.turns;
  pushCluster(summary.performance, row.seed, value);
  pushCluster(summary.winRate, row.seed, Number(value === 1));
  pushCluster(summary.lossRate, row.seed, Number(value === 0));
  pushCluster(summary.tieRate, row.seed, Number(value === 0.5));
}

function summarize(entry) {
  const { wins, losses, ties, played, stats, turns } = entry;
  const quantile = q => {
    const target = Math.ceil(stats.decisions * q);
    let found = 0;
    for (const [bucket, count] of Object.entries(stats.hist)) {
      found += count;
      if (found >= target) return 2 ** ((Number(bucket) + 0.5) / 8) / 1e6;
    }
    return null;
  };
  const ratio = (numerator, denominator) => denominator ? numerator / denominator : null;
  return {
    played, wins, losses, ties, winRate: wins / played, lossRate: losses / played, tieRate: ties / played,
    winCI95: bounded(interval(entry.winRate), 0, 1), lossCI95: bounded(interval(entry.lossRate), 0, 1),
    tieCI95: bounded(interval(entry.tieRate), 0, 1), performance: bounded(interval(entry.performance), 0, 1),
    turns: ratio(turns, played), melds: ratio(stats.melds, played),
    stranded: ratio(stats.stranded, stats.discardDecisions),
    helpful: ratio(stats.helpful, stats.discarded), defensive: ratio(stats.defensive, stats.discarded),
    meanMs: ratio(stats.nanos / 1e6, stats.decisions), p50Ms: quantile(0),
    p95Ms: quantile(0.95), p99Ms: quantile(0.99),
    observationMs: ratio(stats.observationNanos / 1e6, played),
    history: ratio(stats.memory, stats.decisions), evidence: ratio(stats.evidence, stats.decisions),
    sightings: ratio(stats.observed, stats.decisions), stats
  };
}

function probabilityBound(changed, total) {
  if (changed >= total) return 1;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 50; step++) {
    const p = (low + high) / 2;
    let term = (1 - p) ** total;
    let cumulative = term;
    for (let i = 1; i <= changed; i++) {
      term *= (total - i + 1) / i * p / (1 - p);
      cumulative += term;
    }
    if (cumulative > 0.05) low = p;
    else high = p;
  }
  return high;
}

function comparison(label, clusters, threshold) {
  const result = bounded(interval(clusters), -1, 1);
  const changed = [...clusters.values()].filter(block => block.differs).length;
  if (changed < 8 && result.seeds >= 2) {
    const size = Math.max(...[...clusters.values()].map(block => block.count));
    const complete = [...clusters.values()].filter(block => block.count === size);
    const bound = probabilityBound(complete.filter(block => block.differs).length, complete.length);
    // A seed can shift no more than one point, even when its result changes
    // on every rotation. This bound avoids a zero-width CI for rare changes.
    result.lower = Math.min(result.lower, -bound);
    result.upper = Math.max(result.upper, bound);
  }
  return {
    label, ...result, threshold, changedSeeds: changed,
    significant: result.lower > 0 || result.upper < 0,
    practical: result.lower !== null && result.lower >= threshold,
    equivalent: result.lower !== null && result.lower >= -threshold && result.upper <= threshold
  };
}

export function aggregate(matches, suite, threshold) {
  const byStrategy = new Map();
  const matchups = [];
  const comparisons = [];
  const examples = [];
  for (const match of matches) {
    if (!match.games) continue;
    const sides = [accumulator(), accumulator()];
    match.rows.forEach(row => sides.forEach((side, i) => addGame(side, row, i)));
    const participants = match.ids.map((id, i) => {
      const total = byStrategy.get(id) ?? accumulator();
      byStrategy.set(id, total);
      match.rows.forEach(row => addGame(total, row, i));
      addStats(total.stats, match.totals[i]);
      addStats(sides[i].stats, match.totals[i]);
      return { id, ...summarize(sides[i]) };
    });
    matchups.push({ games: match.games, participants, position0: match.bySeat[0], started: match.bySeat[1] });
    if (match.changedExample && examples.filter(example => example.events.some(event => event.changed)).length < 5) {
      examples.push(match.changedExample);
    } else if (!examples.length && match.example) examples.push(match.example);
  }

  if (suite === 'torneo') {
    for (let i = 1; i < levels.length; i++) {
      const high = levels[i];
      const low = levels[i - 1];
      const match = matches.find(entry => entry.ids.includes(high) && entry.ids.includes(low));
      if (!match?.games) continue;
      const clusters = new Map();
      match.rows.forEach(row => pushCluster(clusters, row.seed, score(row.winner, match.ids.indexOf(high)) - 0.5));
      comparisons.push(comparison(`${high} contra ${low}`, clusters, threshold));
    }
  } else if (suite === 'memoria') {
    function againstSameControls(candidate, reference) {
      const clusters = new Map();
      for (const control of controls) {
        const rows = id => matches.find(match => match.ids[0] === id && match.ids[1] === control)?.rows ?? [];
        const paired = new Map(rows(reference).map(row => [`${row.seed}/${row.rotation}`, score(row.winner, 0)]));
        for (const row of rows(candidate)) {
          const match = paired.get(`${row.seed}/${row.rotation}`);
          if (match !== undefined) pushCluster(clusters, row.seed, score(row.winner, 0) - match);
        }
      }
      return comparison(`${candidate} − ${reference}`, clusters, threshold);
    }
    for (const id of ['L4', 'L4-selectivo', ...ablations, ...errors, ...memoryVariants]) {
      comparisons.push(againstSameControls(id, 'L3'));
    }
    comparisons.push(againstSameControls('L4-selectivo', 'L4'));
    for (const policy of policies) {
      for (const size of capacities) {
        comparisons.push(againstSameControls(memoryId(policy, size), 'sin-descartes'));
      }
      for (let i = 1; i < capacities.length; i++) {
        comparisons.push(againstSameControls(memoryId(policy, capacities[i]), memoryId(policy, capacities[i - 1])));
      }
    }
  }
  if (suite === 'oracle') {
    for (const match of matches) {
      const clusters = new Map();
      match.rows.forEach(row => pushCluster(clusters, row.seed, score(row.winner, 0) - 0.5));
      if (match.games) comparisons.push(comparison(`Oracle contra ${match.ids[1]}`, clusters, threshold));
    }
  }
  return { strategies: [...byStrategy].map(([id, entry]) => ({ id, ...summarize(entry) })),
    matchups, comparisons, examples };
}

export async function runExperiment(options) {
  const matchups = matchupList(options.suite, options.strategies);
  const gameCounts = matchups.map((_, i) => Math.floor(options.games / matchups.length) +
    Number(i < options.games % matchups.length));
  const randomFactory = generators[options.prng ?? 'mulberry32'];
  if (!Object.hasOwn(generators, options.prng ?? 'mulberry32')) throw new Error('PRNG desconocido');
  const random = randomFactory(options.seed);
  if (options.suite === 'oracle' && !options.laboratory) throw new Error('Oracle requiere modo laboratorio');
  const used = new Set(options.excludeSeeds ?? []);
  const requiredSeeds = Math.ceil(Math.max(...gameCounts) / 4);
  const seeds = options.dealSeeds ? options.dealSeeds.slice(0, requiredSeeds) : [];
  if (options.dealSeeds && (seeds.length !== requiredSeeds || new Set(seeds).size !== requiredSeeds ||
      seeds.some(seed => !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || used.has(seed)))) {
    throw new Error('Lista fija de semillas insuficiente, duplicada o inválida');
  }
  while (seeds.length < requiredSeeds) {
    const seed = uniformInteger(random, 0x100000000);
    if (!used.has(seed)) seeds.push(seed);
    used.add(seed);
  }
  const tasks = matchups.map((ids, i) => ({ ...options, ids, games: gameCounts[i], seeds }));
  const groups = Array.from({ length: Math.min(options.workers, tasks.length) }, () => []);
  tasks.forEach((task, i) => groups[i % groups.length].push({ task, i }));
  const results = await Promise.all(groups.map(group => group.length && groups.length > 1
    ? new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: group, execArgv: [] });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => { if (code !== 0) reject(new Error(`Falló el worker (${code})`)); });
    })
    : group.map(({ task, i }) => ({ i, result: runMatch(task) }))));
  const matches = results.flat().sort((a, b) => a.i - b.i).map(item => item.result);
  const endings = {};
  const telemetry = options.counterfactual ? newTelemetry() : null;
  const samples = {};
  for (const match of matches) {
    for (const [end, count] of Object.entries(match.endings)) endings[end] = (endings[end] || 0) + count;
    if (telemetry) {
      for (const [id, stats] of Object.entries(match.telemetry)) {
        for (const [metric, value] of Object.entries(stats)) telemetry[id][metric] += value;
      }
    }
    for (const { kind, eligible, cases } of match.forks) {
      const sample = samples[kind] ??= { eligible: 0, cases: [] };
      sample.eligible += eligible;
      sample.cases.push(...cases.map(data => ({ ...data, ids: match.ids })));
    }
  }
  const forks = Object.entries(samples).map(([kind, { eligible, cases }]) => {
    const clusters = new Map();
    cases.forEach(data => pushCluster(clusters, data.seed, data.delta));
    return { kind, eligible, improved: cases.filter(data => data.delta > 0).length,
      worsened: cases.filter(data => data.delta < 0).length, ...bounded(interval(clusters), -1, 1), cases };
  });
  return { options, ...aggregate(matches, options.suite, options.threshold), telemetry, forks, endings,
    rows: matches.flatMap(match => match.rows.map(row => ({
      ...row, a: match.ids[0], b: match.ids[1], first: Math.floor(row.rotation / 2) === 0 ? 'a' : 'b'
    }))) };
}

if (parentPort) parentPort.postMessage(workerData.map(({ task, i }) => ({ i, result: runMatch(task) })));
