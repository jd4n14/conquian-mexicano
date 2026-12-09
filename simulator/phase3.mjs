import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { availableParallelism } from 'node:os';
import { auditPhaseTwo, archiveCsv, phaseTwoReplay } from './phase3-audit.mjs';
import { report } from './phase3-report.mjs';
import { certainty, contrastScores, makeDeals, primary, runTasks, secondary, summarize } from './phase3-run.mjs';

const project = new URL('../', import.meta.url);
const old = new URL('results/fase2/', project);
const defaultPath = fileURLToPath(new URL('results/fase3/', project));
const sampleBudgets = [6, 12, 24];
const benchmarkSamples = 48;
const practical = 0.02;
const target = 0.03;
// Two-sided family-wise 95% across the three primary contrasts.
const adjustedZ = 2.39397979982;

function positive(value, min, max) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`Valor fuera de rango: ${value}`);
  return result;
}

function tune(points, budgets = sampleBudgets) {
  const rows = budgets.map((samples, i) => ({
    samples,
    count: points.length,
    heldOutScore: points.reduce((sum, point) => sum + point.choices[i].value, 0) / points.length,
    changed: points.filter(point => point.choices[i].index !== point.heuristic).length
  }));
  const best = Math.max(...rows.map(row => row.heldOutScore));
  const chosen = rows.find(row => best - row.heldOutScore <= 0.008);
  assert.ok(chosen);
  return { rows, selected: chosen.samples, tolerance: 0.008 };
}

function budget(calibration, maximum) {
  const estimates = primary.map(spec => {
    const { sd } = certainty(contrastScores(calibration, spec), adjustedZ);
    const wanted = Math.max(2, Math.ceil((adjustedZ * sd / target) ** 2));
    return { key: spec.key, sd, wanted };
  });
  const chosen = Math.min(maximum, Math.max(160, ...estimates.map(row => row.wanted)));
  return { estimates, max: maximum, target, chosen };
}

function quality(points) {
  return ['H0', 'H5', 'HT', 'HO'].map(id => {
    const states = points.filter(point => point.id === id);
    const changed = states.filter(point => point.heuristic !== point.choices[0].index);
    const deltas = states.map(point => point.choices[0].value - point.heuristicValue);
    const realized = states.map(point => point.choices[0].outcomeChange);
    const estimated = deltas.length > 1 ? certainty(deltas) : null;
    const actual = realized.length > 1 ? certainty(realized) : null;
    return { id, states: states.length, changed: changed.length, estimated, actual,
      improved: realized.filter(value => value > 0).length, worsened: realized.filter(value => value < 0).length };
  });
}

function csv(rows) {
  const keys = Object.keys(rows[0]);
  return [keys.join(','), ...rows.map(row => keys.map(key => row[key] == null ? '' :
    `"${String(row[key]).replaceAll('"', '""')}"`).join(','))].join('\n') + '\n';
}

async function render(output, data) {
  await writeFile(resolve(output, 'reporte-fase3.html'), report(data));
  console.log(resolve(output, 'reporte-fase3.html'));
}

async function main() {
  const { values: options } = parseArgs({ options: {
    workers: { type: 'string', default: String(Math.min(4, availableParallelism())) },
    'max-deals': { type: 'string', default: '384' },
    development: { type: 'string', default: '8' }, calibration: { type: 'string', default: '32' },
    out: { type: 'string', default: defaultPath }, help: { type: 'boolean' },
    'render-only': { type: 'boolean' }, replay: { type: 'string' }
  } });
  if (options.help) {
    console.log('node simulator/phase3.mjs [--workers 4] [--max-deals 384] [--out RUTA] [--render-only] [--replay oracle:1]');
    return;
  }
  const output = resolve(options.out);
  const archives = ['results/', 'results/fase2/'].map(path => resolve(fileURLToPath(new URL(path, project))));
  if (archives.includes(output)) throw new Error('El archivo de experimentos anteriores debe permanecer separado');
  const analysisPath = resolve(output, 'analisis.json');
  if (options['render-only'] || options.replay) {
    const data = JSON.parse(await readFile(analysisPath, 'utf8'));
    if (options['render-only']) await render(output, data);
    else {
      const match = /^(oracle|history|ties):(\d+)$/.exec(options.replay);
      const item = match && data.audit[match[1]].examples[Number(match[2]) - 1];
      if (!item) throw new Error('Ejemplo desconocido');
      const run = { ...item, prng: match[1] === 'oracle' ? 'xoshiro128ss' : 'mulberry32' };
      const base = phaseTwoReplay(run);
      const branch = item.action && phaseTwoReplay({ ...run, intervention: item.action });
      assert.deepEqual(base.scores, item.original ?? item.scores);
      if (branch) assert.deepEqual(branch.scores, item.alternative);
      console.log(JSON.stringify({ ...item, verified: { base: base.scores, alternative: branch?.scores } }, null, 2));
    }
    return;
  }

  const workers = positive(options.workers, 1, 64);
  const maximum = positive(options['max-deals'], 8, 2048);
  const development = makeDeals('desarrollo', positive(options.development, 1, 64));
  const calibration = makeDeals('calibracion', positive(options.calibration, 4, 192));
  const validation = makeDeals('validacion', maximum);
  const archivedFiles = (await readdir(old)).filter(name => name.endsWith('-partidas.csv'));
  const archived = await Promise.all(archivedFiles.map(async name => archiveCsv(await readFile(new URL(name, old), 'utf8'))));
  const used = new Set(archived.flat().map(row => row.seed));
  for (const deal of [...development, ...calibration, ...validation]) {
    assert.ok(!used.has(deal.seed), 'Semilla duplicada entre etapas experimentales');
    used.add(deal.seed);
  }
  await mkdir(output, { recursive: true });

  const audit = await auditPhaseTwo(old);
  console.log(`Archivo fase 2 · ${audit.oracle.losses} derrotas Oracle · ${audit.history.cases} bifurcaciones adversas · ${audit.ties.games} empates`);
  const evaluate = (deals, samples, verify = false) =>
    runTasks(deals.map(deal => ({ kind: 'evaluate', deal, samples, verify })), workers);
  const points = async (deals, sizes) => (await runTasks(deals.map(deal => ({
    kind: 'quality', deal, sizes, evaluationSamples: benchmarkSamples
  })), workers)).flat();
  const develop = await evaluate(development, sampleBudgets[0], true);
  console.log(`Desarrollo · ${development.length} repartos y ${develop.flatMap(row => row.rows).length} partidas con conservación verificada`);

  const calibrationPoints = await points(calibration, sampleBudgets);
  const tuning = tune(calibrationPoints);
  const calibrated = await evaluate(calibration, tuning.selected);
  const size = budget(calibrated, maximum);
  console.log(`Calibración · ${calibration.length} repartos · ${tuning.selected} mundos por decisión · objetivo de ±${target * 100} pp · ${size.chosen} repartos de validación`);
  const usedValidation = validation.slice(0, size.chosen);
  const checked = [];
  for (let offset = 0; offset < usedValidation.length; offset += 64) {
    checked.push(...await evaluate(usedValidation.slice(offset, offset + 64), tuning.selected));
    console.log(`Validación · ${checked.length}/${size.chosen} repartos`);
  }
  const decisionStates = await points(usedValidation.slice(0, 64), [tuning.selected]);
  const rows = checked.flatMap(row => row.rows);
  const results = {
    settings: { sampleBudgets, benchmarkSamples, practical, target, adjustedZ, workers },
    development: development.map(deal => deal.seed),
    calibration: { seeds: calibration.map(deal => deal.seed), tuning, points: calibrationPoints },
    validation: { seeds: usedValidation.map(deal => deal.seed), size, games: rows.length,
      metrics: summarize(checked), quality: quality(decisionStates), points: decisionStates,
      primary: primary.map(spec => ({ ...spec, ...certainty(contrastScores(checked, spec), adjustedZ) })),
      secondary: secondary.map(spec => ({ ...spec, ...certainty(contrastScores(checked, spec)) })) },
    audit
  };
  await Promise.all([
    writeFile(analysisPath, JSON.stringify(results, null, 2) + '\n'),
    writeFile(resolve(output, 'validacion-partidas.csv'), csv(rows))
  ]);
  await render(output, results);
}

main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
