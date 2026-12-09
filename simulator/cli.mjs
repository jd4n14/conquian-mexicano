import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { levels, runExperiment, scales, workersDefault } from './experiment.mjs';
import { renderReport } from './report.mjs';
import { strategies } from './strategy.mjs';
import { generators } from './random.mjs';

const aliases = {
  suite: { type: 'string', default: 'ambos' },
  scale: { type: 'string', default: 'preliminar' },
  games: { type: 'string' },
  seed: { type: 'string', default: '20261209' },
  strategies: { type: 'string' },
  workers: { type: 'string', default: String(workersDefault) },
  prng: { type: 'string', default: 'mulberry32' },
  counterfactual: { type: 'boolean' },
  forks: { type: 'string', default: '0' },
  forget: { type: 'string' },
  'false-recall': { type: 'string' },
  threshold: { type: 'string', default: '0.02' },
  out: { type: 'string', default: 'results/ejecuciones' },
  exchange: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }
};

function number(value, name, { min = 0, max = 1, integer = false } = {}) {
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max ||
      integer && !Number.isInteger(parsed)) throw new Error(`Valor inválido para --${name}`);
  return parsed;
}

function csv(rows) {
  const keys = Object.keys(rows[0] ?? {});
  const quote = value => value === null || value === undefined ? '' :
    `"${String(value).replaceAll('"', '""')}"`;
  return [keys.join(','), ...rows.map(row => keys.map(key => quote(row[key])).join(','))].join('\n') + '\n';
}

function summaryRows(result) {
  return result.matchups.flatMap(match => match.participants.map((participant, index) => {
    const { winCI95, lossCI95, tieCI95, performance, stats, ...metrics } = participant;
    return {
      ...metrics, rival: match.participants[1 - index].id, index, score: performance.estimate,
      scoreLow: performance.lower, scoreHigh: performance.upper,
      winLow: winCI95.lower, winHigh: winCI95.upper, lossLow: lossCI95.lower, lossHigh: lossCI95.upper,
      tieLow: tieCI95.lower, tieHigh: tieCI95.upper,
      exact: stats.exact ?? 0, sampled: stats.sampled ?? 0, hypotheses: stats.hypotheses ?? 0,
      improvements: stats.improved ?? 0, regressions: stats.worsened ?? 0
    };
  }));
}

async function main() {
  const { values: flags } = parseArgs({ options: aliases });
  if (flags.help) {
    console.log(`node simulator/cli.mjs [opciones]

--suite torneo|memoria|ambos         Predeterminado ambos
--scale smoke|preliminar|completo    100 / 10000 / 100000 partidas por suite
--games N                           Sobrescribe el tamaño de cada suite elegida
--seed N                            Semilla raíz uint32
--strategies L0,L1,L2,L3,L4         Participantes del torneo
--workers N                         Procesos lógicos de trabajo en paralelo
--prng mulberry32|xoshiro128ss       Generador de la simulación
--counterfactual                    Activa políticas sombra L0–L4
--forks N                           Bifurcaciones por contraste y enfrentamiento
--forget P --false-recall P         Tasas por descarte elegible en variantes de error
--threshold P                       Umbral práctico en puntos de resultado (0.02 = 2 pp)
--exchange                          Ejecuta el cambio inicial en todos los repartos
--out RUTA                          Directorio de resultados`);
    return;
  }
  if (!['ambos', 'torneo', 'memoria'].includes(flags.suite)) throw new Error('Suite inválida');
  if (!Object.hasOwn(generators, flags.prng)) throw new Error('PRNG desconocido');
  if (!Object.hasOwn(scales, flags.scale)) throw new Error('Escala inválida');
  const selected = flags.strategies?.split(',').map(id => id.trim()) ?? levels;
  if (new Set(selected).size !== selected.length || selected.some(id => !strategies.has(id))) {
    throw new Error(`Estrategias válidas: ${[...strategies.keys()].join(', ')}`);
  }
  if (flags.suite === 'memoria' && flags.strategies) throw new Error('--strategies modifica la suite torneo');
  const options = {
    games: flags.games ? number(flags.games, 'games', { min: 1, max: 1000000, integer: true }) : scales[flags.scale],
    seed: number(flags.seed, 'seed', { max: 0xffffffff, integer: true }),
    workers: number(flags.workers, 'workers', { min: 1, max: 64, integer: true }),
    threshold: number(flags.threshold, 'threshold'),
    exchange: flags.exchange ?? false,
    prng: flags.prng,
    counterfactual: flags.counterfactual ?? flags.forks !== '0',
    forksPerMatch: number(flags.forks, 'forks', { max: 100, integer: true }),
    forget: flags.forget === undefined ? 0.15 : number(flags.forget, 'forget'),
    falseRecall: flags['false-recall'] === undefined ? 0.10 : number(flags['false-recall'], 'false-recall'),
    strategies: selected
  };
  const suiteNames = flags.suite === 'ambos' ? ['torneo', 'memoria'] : [flags.suite];
  const results = [];
  const output = resolve(flags.out);
  await mkdir(output, { recursive: true });
  for (const suite of suiteNames) {
    const result = await runExperiment({ ...options, suite });
    const { rows, ...summary } = result;
    await Promise.all([
      writeFile(resolve(output, `${suite}.json`), JSON.stringify(summary, null, 2) + '\n'),
      writeFile(resolve(output, `${suite}-partidas.csv`), csv(rows)),
      writeFile(resolve(output, `${suite}-enfrentamientos.csv`), csv(summaryRows(result))),
      writeFile(resolve(output, `${suite}-comparaciones.csv`), csv(result.comparisons))
    ]);
    results.push(summary);
    console.log(`${suite} · ${rows.length} partidas · ${result.matchups.length} enfrentamientos`);
  }
  await writeFile(resolve(output, 'reporte.html'), renderReport(results));
  console.log(resolve(output, 'reporte.html'));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
