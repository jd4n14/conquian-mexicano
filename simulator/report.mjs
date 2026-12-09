import { capacities, memoryId, policies } from './strategy.mjs';
import { cards } from './rules.mjs';

const names = { recent: 'Recientes', own: 'Propia mano', rival: 'Rival', group: 'Valor o palo' };
const colors = ['#134f9c', '#b1412c', '#187451', '#75509a'];
const fmt = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
const fine = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 5 });
const percentage = value => value == null ? '—' : `${fmt.format(value * 100)} %`;
const points = value => value == null ? '—' : `${value > 0 ? '+' : ''}${fmt.format(value * 100)} pp`;
const num = value => value == null ? '—' : fmt.format(value);
const ms = value => value == null ? '—' : fine.format(value);
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const ci = (item, format = points) => item?.lower == null ? '—' :
  `[${format(item.lower)}, ${format(item.upper)}]`;

function table(headers, rows, label = '') {
  return `<div class="scroll"><table aria-label="${escape(label)}"><thead><tr>${headers.map(value => `<th scope="col">${escape(value)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
    `<tr><th scope="row">${escape(row[0])}</th>${row.slice(1).map(value => `<td>${escape(value)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function chart(title, labels, series, zero = false) {
  const values = series.flatMap(data => data.values.filter(value => value != null));
  if (!values.length) return '';
  const ymin = Math.min(...values, zero ? 0 : Math.min(...values) - 0.015);
  const ymax = Math.max(...values, zero ? 0 : Math.max(...values) + 0.015, ymin + 0.015);
  const width = 660, height = 253, left = 72, right = 24, top = 18, bottom = 39;
  const x = i => left + (width - left - right) * (labels.length === 1 ? 0.5 : i / (labels.length - 1));
  const y = value => height - bottom - (height - top - bottom) * (value - ymin) / (ymax - ymin);
  const ticks = Array.from({ length: 5 }, (_, i) => ymin + i / 4 * (ymax - ymin));
  return `<figure><figcaption>${escape(title)}</figcaption><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}">
    ${ticks.map(tick => `<line x1="${left}" x2="${width - right}" y1="${y(tick)}" y2="${y(tick)}" stroke="#d8e0e7"/><text x="${left - 8}" y="${y(tick) + 4}" text-anchor="end">${escape(zero ? points(tick) : percentage(tick))}</text>`).join('')}
    ${zero ? `<line x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}" stroke="#82969f"/>` : ''}
    ${labels.map((label, i) => `<text x="${x(i)}" y="${height - 12}" text-anchor="middle">${escape(label)}</text>`).join('')}
    ${series.map(({ label, values }, j) => {
      const color = colors[j % colors.length];
      const coordinates = values.map((value, i) => value == null ? null : [x(i), y(value), value]).filter(Boolean);
      return `<polyline points="${coordinates.map(([a, b]) => `${a},${b}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2.5"/>${coordinates.map(([a, b, value]) =>
        `<circle cx="${a}" cy="${b}" r="4" fill="${color}"><title>${escape(label)} · ${escape(zero ? points(value) : percentage(value))}</title></circle>`).join('')}`;
    }).join('')}</svg><ul class="legend">${series.map(({ label }, i) => `<li style="border-color:${colors[i % colors.length]}">${escape(label)}</li>`).join('')}</ul></figure>`;
}

function comparisonTable(comparisons) {
  return table(['Contraste', 'Diferencia', 'IC 95 %', 'Semillas', 'Semillas con cambio', 'Evidencia'], comparisons.map(item => [
    item.label, points(item.estimate), ci(item), num(item.seeds), num(item.changedSeeds), interpretation(item)
  ]), 'Comparaciones por semilla');
}

function interpretation(item) {
  if (!item || item.lower == null) return 'Sin IC';
  if (item.practical) return 'Mejora práctica respaldada';
  if (item.upper <= -item.threshold) return 'Pérdida práctica respaldada';
  if (item.equivalent) return 'Dentro del margen práctico';
  if (item.significant) return item.estimate > 0 ? 'Mejora estadística' : 'Pérdida estadística';
  return 'Inconcluso';
}

function tournament(suite) {
  if (!suite) return '';
  const ids = suite.options.strategies;
  const byId = new Map(suite.strategies.map(entry => [entry.id, entry]));
  const matrix = ids.map(a => [a, ...ids.map(b => {
    const match = suite.matchups.find(entry => entry.participants.some(p => p.id === a) &&
      entry.participants.some(p => p.id === b) && (a !== b || entry.participants.every(p => p.id === a)));
    if (!match) return '—';
    if (a === b) return percentage(match.participants.reduce((sum, p) => sum + p.winRate, 0) / 2);
    return percentage(match.participants.find(p => p.id === a).winRate);
  })]);
  return `<section><h2>Torneo por nivel</h2>
    <p>Cada celda es el porcentaje de partidas ganadas por el nivel de la fila ante la columna. La diagonal promedia las dos posiciones.</p>
    ${table(['Nivel', ...ids], matrix, 'Matriz de victorias')}
    ${chart('Puntuación global del torneo', ids, [{ label: 'Victoria + ½ empate', values: ids.map(id => byId.get(id)?.performance.estimate) }])}
    ${table(['Nivel', 'Partidas jugadas', 'Victorias', 'IC de victorias', 'Derrotas', 'Empates', 'Puntuación'],
      ids.filter(id => byId.has(id)).map(id => {
        const p = byId.get(id);
        return [id, num(p.played), percentage(p.winRate), ci(p.winCI95, percentage), percentage(p.lossRate),
          percentage(p.tieRate), percentage(p.performance.estimate)];
      }), 'Resultados por nivel')}
    <h3>Rendimientos decrecientes</h3>
    <p>Ventaja directa del nivel superior ante el anterior, medida en puntos de puntuación por partida sobre el 50 %. Los niveles pueden empeorar.</p>
    ${chart('Ventaja frente al nivel anterior', suite.comparisons.map(item => item.label.replace(' contra ', ' / ')),
      [{ label: 'Diferencia sobre 50 %', values: suite.comparisons.map(item => item.estimate) }], true)}
    ${comparisonTable(suite.comparisons)}
  </section>`;
}

function memory(suite) {
  if (!suite) return '';
  const estimates = new Map(suite.comparisons.map(item => [item.label, item]));
  const contrast = id => estimates.get(`${id} − L3`);
  const memoryRows = policies.flatMap(policy => capacities.map(capacity => contrast(memoryId(policy, capacity))).filter(Boolean));
  const related = prefix => suite.comparisons.filter(item => prefix.some(word => item.label.startsWith(word)));
  return `<section><h2>Memoria humana y ablaciones</h2>
    <p>Las variantes se enfrentan a L0 y L3. Cada diferencia usa las mismas semillas, posiciones, primer turno y rival de control que la referencia.</p>
    ${chart('Cambio frente a L3 según capacidad de memoria', capacities.map(n => Number.isFinite(n) ? String(n) : 'Todas'),
      policies.map(policy => ({ label: names[policy], values: capacities.map(n => contrast(memoryId(policy, n))?.estimate) })), true)}
    ${comparisonTable(memoryRows)}
    <details><summary>Beneficio frente a jugar sin memoria de descartes</summary>${comparisonTable(suite.comparisons.filter(item =>
      item.label.startsWith('mem-') && item.label.endsWith(' − sin-descartes')))}</details>
    <details><summary>Ganancia marginal por capacidad</summary>${comparisonTable(suite.comparisons.filter(item => item.label.includes(' − mem-')))}</details>
    <h3>Impacto de los errores</h3>
    <p>Probabilidades por descarte elegible en las variantes correspondientes. Olvido ${percentage(suite.options.forget)} y sustitución por una identidad incorrecta ${percentage(suite.options.falseRecall)}.</p>
    ${comparisonTable(related(['error-']))}
    <h3>Ablaciones e inferencia selectiva</h3>
    ${comparisonTable(related(['sin-', 'solo-', 'L4']))}
  </section>`;
}

function costs(suite) {
  const contestants = suite.options.suite === 'torneo' ? suite.strategies :
    suite.strategies.filter(item => ['L3','L4','L4-selectivo'].includes(item.id));
  return `<h3>${suite.options.suite === 'torneo' ? 'Torneo' : 'Controles de memoria'}</h3>${table([
    'Nivel', 'Turnos', 'Ligas', 'Cartas bloqueadas / pago', 'Pagos aprovechables', 'Defensa efectiva', 'Media ms', 'p50 ms', 'p95 ms', 'p99 ms',
    'Observación ms / partida', 'Descartes consultados / decisión', 'Señales / decisión', 'Eventos recordados / decisión',
    'Inferencia exacta', 'Monte Carlo', 'Hipótesis'
  ], contestants.map(p => [p.id, num(p.turns), num(p.melds), num(p.stranded), percentage(p.helpful), percentage(p.defensive),
    ms(p.meanMs), ms(p.p50Ms), ms(p.p95Ms), ms(p.p99Ms), ms(p.observationMs), num(p.history), num(p.evidence), num(p.sightings),
    num(p.stats.exact ?? 0), num(p.stats.sampled ?? 0), num(p.stats.hypotheses ?? 0)]), 'Costos y decisiones')}`;
}

function inference(suite) {
  if (!suite) return '';
  const contestants = suite.strategies.filter(p => p.id.startsWith('L4'));
  return `<section><h2>Cuándo cambia una decisión la inferencia</h2>
    <p>Se compara la elección posterior con la elección del modelo básico de L3 sobre el mismo estado observable. La mejora local en un descarte se verifica contra la mano real en el motor. El efecto sobre victorias por contexto requeriría intervenir en esa decisión y volver a simular la partida.</p>
    ${table(['Nivel', 'Decisión / cartas ligadas por el rival / dificultad', 'Cálculos', 'Cambios', 'Tasa'],
      contestants.flatMap(p => Object.entries(p.stats.contexts).sort().map(([key, context]) =>
        [p.id, key, num(context.calls), num(context.changed), percentage(context.changed / context.calls)])), 'Inferencia por situación')}
    ${table(['Nivel', 'Pagos perjudiciales evitados', 'Pagos perjudiciales introducidos'], contestants.map(p =>
      [p.id, num(p.stats.improved ?? 0), num(p.stats.worsened ?? 0)]), 'Efecto inmediato de la inferencia')}
  </section>`;
}

function examples(results) {
  const selected = results.flatMap(suite => suite.examples.slice(0, 4));
  const label = value => Array.isArray(value) ? value.map(id => cardNames[id]).join(', ') : typeof value === 'number' ? cardNames[value] : ({ pass: 'pasar', attach: 'pegar', meld: 'ligar' })[value] ?? value;
  const events = record => {
    const decisions = record.events.filter(event => event.kind === 'decision');
    const updated = decisions.filter(event => event.changed);
    return (updated.length ? updated : decisions.slice(0, 3)).map(event => [
      num(event.turn), record.ids[event.seat ^ record.swapped], event.phase,
      label(event.center) ?? '—', label(event.hand), label(event.chosen), label(event.withoutInference ?? event.baseline),
      num(event.rival), percentage(event.estimates?.use), percentage(event.estimates?.win)
    ]);
  };
  return `<section><h2>Partidas reproducibles</h2><p>Se muestra una partida inicial y partidas tempranas con cambios de decisión. Los ejemplos ilustran el mecanismo. Las frecuencias se calculan sobre la suite completa.</p>
    ${selected.map(record => `<details><summary>${escape(record.ids.join(' / '))} · semilla ${record.seed} · ${record.turns} turnos · ${record.winner === null ? 'tablas' : `ganó ${escape(record.ids[record.winner])}`}</summary>
      <p>Abrió ${escape(record.ids[record.first ^ record.swapped])}. En la posición 0 jugó ${escape(record.ids[record.swapped])}.</p>
      ${table(['Turno', 'Nivel', 'Decisión', 'Centro', 'Mano propia', 'Elección', 'Referencia', 'Rival en mesa', 'P(aprovechar)', 'P(ganar)'],
        events(record), 'Decisiones de la partida')}</details>`).join('')}</section>`;
}

const cardNames = cards.map(card => `${card.label} de ${card.suitName}`);

function executive(tournamentSuite, memorySuite) {
  const adjacent = tournamentSuite?.comparisons ?? [];
  const memory = memorySuite?.comparisons ?? [];
  const one = label => memory.find(x => x.label === label);
  const biggest = memory.filter(item => item.label.startsWith('mem-') && item.label.endsWith(' − L3') && item.estimate != null)
    .sort((a, b) => b.estimate - a.estimate)[0];
  const abilities = { L1: 'Recordar descartes relevantes', L2: 'Observar al rival',
    L3: 'Ampliar la memoria y estimar disponibilidad', L4: 'Inferir manos compatibles' };
  const preliminary = adjacent.filter(item => item.estimate != null).map(item => {
    const ability = abilities[item.label.split(' ')[0]];
    return `<li>${ability} · ${points(item.estimate)} frente al nivel anterior. ${interpretation(item)}. IC 95 % ${ci(item)}.</li>`;
  });
  const byPolicy = policies.map(policy => {
    const full = one(`${memoryId(policy, Infinity)} − sin-descartes`);
    const closest = capacities.slice(0, -1).find(n => {
      const item = one(`${memoryId(policy, n)} − sin-descartes`);
      return full?.estimate > 0 && item?.estimate != null && item.estimate >= 0.8 * full.estimate;
    });
    return closest === undefined ? null : `${names[policy]} con ${closest}`;
  }).filter(Boolean);
  const selective = one('L4-selectivo − L4');
  const loss = one('error-ambos − L3');
  const fullStats = memorySuite?.strategies.find(item => item.id === 'L4');
  const selectiveStats = memorySuite?.strategies.find(item => item.id === 'L4-selectivo');
  const calls = p => (p.stats.exact ?? 0) + (p.stats.sampled ?? 0);
  const cost = fullStats && selectiveStats && calls(fullStats) ?
    ` Ejecutó ${percentage(1 - calls(selectiveStats) / calls(fullStats))} menos cálculos avanzados.` : '';
  const practical = adjacent.filter(item => item.practical);
  const recommendations = practical.length
    ? `Prioriza ${practical.map(item => escape(item.label)).join(' y ')} al diseñar ejercicios, porque su ventaja directa supera el umbral con el IC completo.`
    : 'La ventaja de ninguna transición medida queda por encima del umbral práctico con todo su intervalo. Practica reconocer qué cartas completan tus pares y contar sus salidas. Al pagar un descarte con dos opciones parecidas, revisa primero las ligas visibles del rival y luego sus jugadas recientes. Mide tu propio rendimiento antes de dedicar tiempo a memorizar la secuencia completa.';
  return `<section><h2>Resumen ejecutivo</h2>
    ${preliminary.length ? `<ul>${preliminary.join('')}</ul>` : ''}
    ${biggest ? `<p>La mejor estimación entre las políticas de memoria fue <strong>${escape(biggest.label)}</strong>, con ${points(biggest.estimate)} e IC 95 % ${ci(biggest)}. Es una selección exploratoria entre varias comparaciones.</p>` : ''}
    ${byPolicy.length ? `<p>Las capacidades finitas más bajas que recuperaron al menos el 80 % de la ganancia estimada respecto a jugar sin memoria de descartes fueron ${byPolicy.join(', ')}. Se usaron estimaciones puntuales y políticas con ganancia positiva en su versión sin límite.</p>` : memorySuite ? '<p>Las estimaciones no identificaron una capacidad finita que recupere al menos el 80 % de la ganancia de una política con memoria ilimitada y ganancia positiva.</p>' : ''}
    ${selective?.estimate != null ? `<p>Activar la inferencia solo en decisiones críticas produjo ${points(selective.estimate)} frente a activarla en todas las decisiones elegibles. IC 95 % ${ci(selective)}. ${interpretation(selective)}.${cost}</p>` : ''}
    ${loss?.estimate != null ? `<p>Combinar olvido y recuerdo incorrecto cambió la puntuación en ${points(loss.estimate)} frente a L3. IC 95 % ${ci(loss)}.</p>` : ''}
    <h3>Entrenamiento</h3><p>${recommendations}</p>
  </section>`;
}

export function renderReport(results) {
  const tournamentSuite = results.find(item => item.options.suite === 'torneo');
  const memorySuite = results.find(item => item.options.suite === 'memoria');
  const options = results[0].options;
  return `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Experimento de memoria en Conquián</title><style>
  :root{color:#152333;background:#f4f7fa;font:16px/1.6 system-ui,sans-serif}body{margin:0}
  main{max-width:1050px;margin:auto;padding:32px 20px 64px}h1,h2,h3{line-height:1.2}h1{font-size:clamp(2rem,5vw,3.6rem);letter-spacing:-.04em;margin:.35em 0}
  h2{font-size:1.65rem}h3{margin-top:1.65em}p,ul{max-width:82ch}section{padding:clamp(15px,4vw,32px);background:white;border:1px solid #d8e0e7;border-radius:14px;margin-top:24px}
  .scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.88rem;margin:12px 0;font-variant-numeric:tabular-nums}
  th,td{padding:8px 12px;border-bottom:1px solid #d8e0e7;text-align:left}thead th{background:#e9eff5}tbody tr:nth-child(even){background:#f7fafc}
  figure{max-width:710px;margin:28px 0}figcaption{font-weight:700}svg{display:block;width:100%;max-height:292px}svg text{font:13px system-ui;fill:#324658}
  .legend{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:8px 16px;font-size:.85rem}.legend li{border-left:4px solid;padding-left:8px}
  summary{cursor:pointer;font-weight:650;margin:10px 0}code{background:#e9eff5;padding:.1em .25em}a{color:#134f9c}.muted{color:#4c6173}
  </style></head><body><main><header><h1>Memoria y estrategia en Conquián</h1><p class="muted">${results.map(suite =>
    `${num(suite.matchups.reduce((sum, match) => sum + match.games, 0))} partidas de ${suite.options.suite}`).join(' · ')} · Semilla ${options.seed}</p></header>
  ${executive(tournamentSuite, memorySuite)}
  <section><h2>Metodología y métricas</h2>
  <p>Baraja española de 40 cartas. Cada jugador recibe ocho. Las cartas boca arriba se usan para ligar o pegar, se ofrecen una sola vez al adversario cuando corresponde y nunca se añaden a la mano. Se gana con nueve cartas ligadas. El cambio opcional ${options.exchange ? 'se activó' : 'se omitió'} en todas las partidas. Cada reparto se rota por posición y primer turno. Todas las estrategias comparten la evaluación de combinaciones y las reglas.</p>
  <p>Una victoria vale 1, una derrota 0 y un empate ½ para calcular puntuación. Los IC del 95 % agrupan por semilla. Los contrastes incluyen todas las rotaciones compartidas y emplean una aproximación t con varianza agrupada. El umbral práctico predefinido es ${points(options.threshold)}. Con menos de ocho semillas que cambian el resultado, se amplía el intervalo con una cota binomial sobre la frecuencia de cambios en bloques completos. Los contrastes son exploratorios y sus IC son individuales.</p>
  <ul>
    <li>Turnos por partida. Una posesión puede incluir mirar la oferta recibida y voltear del mazo. Ligas por jugador y partida. Se cuentan las nuevas combinaciones cuando se bajan, aunque luego se fusionen.</li>
    <li>Cartas bloqueadas por pago. Cuenta cartas conservadas que pertenecen a un par cuyo complemento ya salió del juego o está expuesto y que carece de otra espera de una carta no descartada ni expuesta.</li>
    <li>Pagos aprovechables. El rival podía bajar una liga o pegar con esa carta. Defensa efectiva. El pago elegido era inocuo y la opción de mayor valor ofensivo era aprovechable. Ambas tasas dividen entre todos los pagos.</li>
    <li>Latencia por llamada de decisión y tiempo de observaciones por partida. Los percentiles se aproximan con intervalos de log₂ de ⅛. Se distinguen el número de llamadas exactas y Monte Carlo, y sus hipótesis evaluadas.</li>
    <li>Historial consultado por decisión. Promedio sobre todas las decisiones de las identidades de descartes, señales del rival vigentes y eventos registrados al entrar a una decisión con alternativas. Las llamadas triviales cuentan cero.</li>
  </ul></section>
  ${tournament(tournamentSuite)}${memory(memorySuite)}
  <section><h2>Costo de decisión y comportamiento</h2>${results.map(costs).join('')}</section>
  ${inference(memorySuite ?? tournamentSuite)}
  ${examples(results)}
  <section><h2>Limitaciones</h2><ul>
  <li>Hay asimetrías de presentación y temporización en el navegador. El simulador usa ambos lados del tapete con el mismo protocolo y un turno de respuesta sin demora para ahorcar.</li>
  <li>Las ponderaciones y el umbral de decisión crítica se fijaron antes de correr esta tanda. La posterior asume manos equiprobables antes de observar señales y usa una verosimilitud heurística. Monte Carlo usa 64 muestras ponderadas. Ninguna variante optimiza partidas completas ni mide aprendizaje humano.</li>
  <li>La posibilidad de aprovechar un pago mide capacidad reglamentaria inmediata. Corregir un descarte localmente puede afectar varios turnos posteriores de manera distinta.</li>
  <li>Los resultados dependen del evaluador compartido, de los rivales y de la semilla. Los tiempos cambian por equipo, carga, compilación JIT y número de workers. Los intervalos amplios dejan abiertas mejoras y pérdidas de magnitud compatible con sus límites. ${memorySuite ? `Las variantes de memoria se compararon sobre un máximo de ${num(Math.max(0, ...memorySuite.comparisons.map(item => item.seeds)))} repartos compartidos por contraste.` : ''}</li>
  </ul></section></main></body></html>`;
}
