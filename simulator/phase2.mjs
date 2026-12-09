import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPhase2 } from './phase2-report.mjs';
import { parseArgs } from 'node:util';
import { interval, levels, runExperiment, workersDefault } from './experiment.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const archive = resolve(project, 'results');
const suites = ['torneo', 'memoria'];
const initial = 20261209;
// Fixed before observing any second-phase results.
const holdouts = [3141592653, 2718281828];

function archiveRows(text) {
  return text.trim().split('\n').slice(1).map(line => {
    const [seed, rotation, winner, turns, a, b, first] = line.replaceAll('"', '').split(',');
    return { seed: Number(seed), rotation: Number(rotation), winner: winner === '' ? null : Number(winner),
      turns: Number(turns), a, b, first };
  });
}

function csv(rows) {
  const columns = Object.keys(rows[0]);
  const encode = value => value == null ? '' : `"${String(value).replaceAll('"', '""')}"`;
  return [columns.join(','), ...rows.map(row => columns.map(key => encode(row[key])).join(','))].join('\n') + '\n';
}

const resultOf = (row, seat) => row.winner === null ? 0.5 : Number(row.winner === seat);

function addObservation(clusters, seed, value) {
  const block = clusters.get(seed) ?? { sum: 0, count: 0 };
  block.sum += value;
  block.count++;
  clusters.set(seed, block);
}

function compareCorrection(before, after) {
  const signature = row => `${row.a}/${row.b}/${row.seed}/${row.rotation}`;
  const original = new Map(before.map(row => [signature(row), row]));
  const clusters = new Map();
  const counts = new Map();
  const ties = new Map();
  let changed = 0;
  for (const row of after) {
    const base = original.get(signature(row));
    if (!base) continue;
    changed += Number(base.winner !== row.winner);
    addObservation(ties, row.seed, Number(row.winner === null) - Number(base.winner === null));
    [row.a, row.b].forEach((id, seat) => {
      const group = clusters.get(id) ?? new Map();
      const delta = resultOf(row, seat) - resultOf(base, seat);
      addObservation(group, row.seed, delta);
      clusters.set(id, group);
      const discordant = counts.get(id) ?? { improved: 0, worsened: 0 };
      discordant.improved += Number(delta > 0);
      discordant.worsened += Number(delta < 0);
      counts.set(id, discordant);
    });
  }
  return { changed, tieDelta: interval(ties), byStrategy: [...clusters].map(([id, values]) =>
    ({ id, ...interval(values), ...counts.get(id) })) };
}

function summarizeOracle(rows) {
  return levels.map(id => {
    const contests = rows.filter(row => row.b === id);
    const grouped = new Map();
    contests.forEach(row => addObservation(grouped, row.seed, resultOf(row, 0) - 0.5));
    return { id, ...interval(grouped), wins: contests.filter(row => row.winner === 0).length,
      losses: contests.filter(row => row.winner === 1).length, ties: contests.filter(row => row.winner === null).length };
  });
}

function positive(value, name, cap) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > cap) throw new Error(`--${name} fuera de rango`);
  return n;
}

async function writeRun(output, label, result) {
  const { rows, ...summary } = result;
  const prefix = `${label}-${result.options.suite}`;
  await Promise.all([
    writeFile(resolve(output, `${prefix}.json`), JSON.stringify(summary, null, 2) + '\n'),
    writeFile(resolve(output, `${prefix}-partidas.csv`), csv(rows))
  ]);
  return {
    label, suite: result.options.suite, seed: result.options.seed, prng: result.options.prng,
    games: rows.length, seeds: [...new Set(rows.map(row => row.seed))], endings: result.endings,
    comparisons: result.comparisons, summary: `${prefix}.json`,
    csv: `${prefix}-partidas.csv`,
    strategies: result.strategies.map(({ id, played, winRate, tieRate, performance }) => ({
      id, played, winRate, tieRate, performance
    })),
    telemetry: result.telemetry,
    forks: result.forks.map(({ cases, ...statistics }) => statistics)
  };
}

async function main() {
  const { values: flags } = parseArgs({ options: {
    help: { type: 'boolean' }, 'render-only': { type: 'boolean' }, games: { type: 'string', default: '10000' },
    'oracle-games': { type: 'string', default: '3000' }, forks: { type: 'string', default: '14' },
    workers: { type: 'string', default: String(workersDefault) },
    out: { type: 'string', default: resolve(archive, 'fase2') }
  } });
  if (flags.help) {
    console.log('node simulator/phase2.mjs [--games 10000] [--oracle-games 3000] [--forks 14] [--workers 4] [--out RUTA] [--render-only]');
    return;
  }
  const output = resolve(flags.out);
  if (output === archive) throw new Error('El directorio de archivo original debe permanecer separado');
  if (flags['render-only']) {
    const data = JSON.parse(await readFile(resolve(output, 'analisis.json'), 'utf8'));
    await writeFile(resolve(output, 'reporte-fase2.html'), renderPhase2(data));
    console.log(resolve(output, 'reporte-fase2.html'));
    return;
  }
  const games = positive(flags.games, 'games', 10000);
  const oracleGames = positive(flags['oracle-games'], 'oracle-games', 10000);
  const forksPerMatch = positive(flags.forks, 'forks', 100);
  const workers = positive(flags.workers, 'workers', 64);
  await mkdir(output, { recursive: true });
  const presets = { games, workers, threshold: 0.02, strategies: levels, exchange: false, forget: 0.15, falseRecall: 0.10 };
  const archived = await Promise.all(suites.map(async suite => {
    const rows = archiveRows(await readFile(resolve(archive, `${suite}-partidas.csv`), 'utf8'));
    const { comparisons } = JSON.parse(await readFile(resolve(archive, `${suite}.json`), 'utf8'));
    return { suite, rows, comparisons, seeds: [...new Set(rows.map(row => row.seed))] };
  }));
  const summaries = [];
  const corrections = {};
  const oracleRows = [];
  const seen = new Set(archived.flatMap(data => data.seeds));

  async function execute(label, options) {
    const result = await runExperiment({ ...presets, ...options });
    const summary = await writeRun(output, label, result);
    summaries.push(summary);
    console.log(`${label} · ${options.suite} · ${summary.games} partidas · ${summary.seeds.length} repartos`);
    return { result, summary };
  }

  for (const archivedSuite of archived) {
    const { suite, rows, seeds } = archivedSuite;
    const corrected = await execute('corregido', {
      suite, seed: initial, dealSeeds: seeds, prng: 'mulberry32', counterfactual: true, forksPerMatch
    });
    const change = compareCorrection(rows, corrected.result.rows);
    assert.equal(change.tieDelta.games, games);
    corrections[suite] = change;
    await execute('prng', { suite, seed: initial, dealSeeds: seeds, prng: 'xoshiro128ss', counterfactual: true });
  }
  for (let index = 0; index < holdouts.length; index++) {
    const seed = holdouts[index];
    const label = `independiente-${index + 1}`;
    const added = new Set();
    for (const suite of suites) {
      const { summary } = await execute(label, {
        suite, seed, excludeSeeds: [...seen], prng: 'xoshiro128ss', counterfactual: true
      });
      summary.seeds.forEach(value => added.add(value));
    }
    added.forEach(value => seen.add(value));
    const { result, summary } = await execute(label, {
      suite: 'oracle', seed, games: oracleGames, excludeSeeds: [...seen], prng: 'xoshiro128ss', laboratory: true
    });
    summary.seeds.forEach(value => seen.add(value));
    oracleRows.push(...result.rows);
  }
  const analysis = {
    initial, holdouts, threshold: presets.threshold, forksPerMatch, summaries, corrections,
    original: archived.map(({ suite, rows, comparisons, seeds }) => ({
      suite, games: rows.length, ties: rows.filter(row => row.winner === null).length,
      seeds: seeds.length, comparisons
    })),
    oracle: summarizeOracle(oracleRows)
  };
  const analysisPath = resolve(output, 'analisis.json');
  await writeFile(analysisPath, JSON.stringify(analysis, null, 2) + '\n');
  await writeFile(resolve(dirname(analysisPath), 'reporte-fase2.html'), renderPhase2(analysis));
  console.log(resolve(output, 'reporte-fase2.html'));
}

main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
