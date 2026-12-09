const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
const count = value => format.format(value);
const percent = ratio => ratio == null ? '—' : `${count(ratio * 100)} %`;
const points = ratio => ratio == null ? '—' : `${ratio > 0 ? '+' : ''}${count(ratio * 100)} pp`;
const interval = (row, render = points) => row?.lower == null ? '—' : `[${render(row.lower)}, ${render(row.upper)}]`;
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const cohortNames = {
  corregido: 'Corrección y mismos repartos', prng: 'Solo cambia el PRNG tras corregir',
  'independiente-1': 'Semilla independiente 1', 'independiente-2': 'Semilla independiente 2'
};

function table(label, columns, rows) {
  return `<div class="scroll"><table><caption>${escape(label)}</caption><thead><tr>${columns
    .map(column => `<th scope="col">${escape(column)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
      `<tr><th scope="row">${escape(row[0])}</th>${row.slice(1).map(value => `<td>${escape(value)}</td>`).join('')}</tr>`
    ).join('')}</tbody></table></div>`;
}

function tieRate(run) {
  return ((run.endings['stock-after-take'] ?? 0) + (run.endings['stock-no-offer'] ?? 0)) / run.games;
}

function metric(n, denominator) {
  return `${count(n)} · ${percent(n / denominator)}`;
}

function findRun(data, label, suite = 'torneo') {
  return data.summaries.find(run => run.label === label && run.suite === suite);
}

function correctionSection(data) {
  return `<section><h2>Qué cambió al corregir el mazo agotado</h2>
    <p>Con el mazo vacío, el evaluador puntúa la victoria inmediata como 1 y las tablas como ½. Pasar la última carta volteada puede dar al rival una victoria, y el modelo descuenta esa probabilidad. Una toma que asegure tablas tiene prioridad sobre un pase con igual puntuación. El ahorcamiento al final del mazo permite seguir jugando la oferta cuando forzar solo puede empatar o perder. La corrección no cambia los pesos de la evaluación con cartas en el mazo.</p>
    ${table('Preliminar original y repetición con las mismas barajas', ['Suite', 'Partidas emparejadas', 'Empate original', 'Empate corregido',
      'Desenlaces distintos', 'Cambio en el empate', 'IC 95 % por reparto'], data.original.map(base => {
      const corrected = findRun(data, 'corregido', base.suite);
      const change = data.corrections[base.suite];
      return [base.suite, count(change.tieDelta.games), percent(base.ties / base.games), percent(tieRate(corrected)),
        metric(change.changed, change.tieDelta.games), points(change.tieDelta.estimate), change.changed === 0 ? 'Sin casos discordantes' : interval(change.tieDelta)];
    }))}
    <p>El contraste empareja rivales, rotación y semilla. El marcador por participante asigna 1 a una victoria, ½ a un empate y 0 a una derrota. La tasa de empates se calcula por partida.</p>
    ${table('Puntuación por nivel antes y después de corregir el torneo', ['Nivel', 'Cambio', 'IC 95 %', 'Mejoró', 'Empeoró'],
      data.corrections.torneo.byStrategy.map(row =>
        [row.id, points(row.estimate), row.improved + row.worsened === 0 ? 'Sin casos discordantes' : interval(row), count(row.improved), count(row.worsened)]))}
  </section>`;
}

function crossRuns(data) {
  const rows = data.summaries.filter(run => run.suite === 'torneo');
  const memory = data.summaries.filter(run => run.suite === 'memoria');
  const edgeNames = data.original[0].comparisons.map(item => item.label);
  const displayed = [
    'sin-descartes − L3', 'sin-observacion − L3', 'sin-probabilidades − L3', 'solo-descartes − L3',
    'mem-recent-3 − L3', 'mem-recent-10 − L3', 'mem-group-3 − L3', 'L4-selectivo − L4'
  ];
  const formatEffect = (run, label) => {
    const edge = run.comparisons.find(item => item.label === label);
    return edge ? `${points(edge.estimate)} ${interval(edge)}` : '—';
  };
  return `<section><h2>Resultados con otro generador y otras semillas</h2>
    <p>La cohorte PRNG mantiene el evaluador corregido, la rotación y las etiquetas de semilla del preliminar. Sustituye Mulberry32 por xoshiro128** en barajado y aleatoriedad interna, con enteros acotados por rechazo. Las etiquetas iguales en esta comparación identifican barajas distintas. Las siguientes dos cohortes usan xoshiro128** con raíces ${data.holdouts.join(' y ')} y conjuntos de repartos disjuntos entre cohortes. El torneo y la suite de memoria pueden compartir repartos dentro de una cohorte. <a href="https://prng.di.unimi.it/">Referencia de xoshiro de Vigna y Blackman</a></p>
    ${table('Puntuación directa del nivel superior sobre 50 % e IC 95 %', ['Cohorte', 'Repartos', 'Empates', ...edgeNames],
      [['Preliminar original', count(data.original[0].seeds), percent(data.original[0].ties / data.original[0].games),
        ...edgeNames.map(label => formatEffect(data.original[0], label))], ...rows.map(run => [
        cohortNames[run.label], count(run.seeds.length), percent(tieRate(run)), ...edgeNames.map(label => formatEffect(run, label))
      ])])}
    ${table('Memoria y ablaciones frente a controles emparejados', ['Contraste', 'Original', ...memory.map(run => cohortNames[run.label])],
      displayed.map(label => [label, formatEffect(data.original[1], label), ...memory.map(run => formatEffect(run, label))]))}
    <p>Los contrastes adyacentes activan simultáneamente el acceso a nuevos datos y el modo de evaluarlos. Las ablaciones y los experimentos que apagan solo el historial ayudan a separar esos efectos. Los intervalos son exploratorios e individuales.</p>
  </section>`;
}

function telemetrySection(data) {
  const reference = findRun(data, 'corregido');
  const render = run => table(`Políticas sombra · ${cohortNames[run.label]} · ${run.suite}`,
    ['Nivel', 'Alternativas', 'Historial relevante', 'Consultó historial', 'Cambió alguna puntuación',
      'Cambió acción por historial', 'Acción distinta del nivel anterior', 'Acción distinta de L0'],
    Object.entries(run.telemetry).map(([id, item]) => [
      id, count(item.alternatives), metric(item.relevantHistory, item.alternatives),
      metric(item.consultedHistory, item.alternatives), metric(item.scoreChanged, item.alternatives),
      metric(item.actionChanged, item.alternatives), id === 'L0' ? '—' : metric(item.versusPrevious, item.alternatives),
      id === 'L0' ? '—' : metric(item.versusL0, item.alternatives)
    ]));
  return `<section><h2>Qué hizo realmente la información</h2>
    <p>Las cinco políticas sombra reciben la misma observación legal del asiento, sus mismos eventos en orden y semillas estables. «Historial relevante» cuenta las oportunidades comunes donde el modelo completo tiene un insumo histórico pertinente para evaluar alguna alternativa. «Consultó» indica que el perfil usó un insumo histórico en una proyección de disponibilidad o riesgo. Los dos efectos siguientes comparan cada perfil consigo mismo con el historial desactivado, manteniendo sus parámetros y su semilla de decisión. Se cuenta un cambio de cualquier puntuación mayor de 10⁻⁹ y, por separado, un cambio de la acción elegida antes de la resolución reglamentaria. Los denominadores incluyen solo decisiones con más de una opción legal.</p>
    ${render(reference)}
    <details><summary>Telemetría de las demás cohortes y de memoria</summary>
      ${data.summaries.filter(run => run !== reference && run.telemetry).map(render).join('')}
    </details>
    <p>En L4, la posterior puede cambiar su conjunto de manos compatibles al quitar el historial. Usar la misma semilla reduce diferencias entre corridas; una aproximación con 64 muestras todavía puede cambiar el orden de opciones muy parecidas.</p>
  </section>`;
}

function forkSection(data) {
  const runs = data.summaries.filter(run => run.forks.length);
  const pretty = value => value.startsWith('historia/') ? `${value.split('/')[1]} sin historial` :
    `${value.split('/')[1]} con acción del nivel anterior`;
  return `<section><h2>Efecto sobre el resultado al bifurcar una decisión</h2>
    <p>Se toman partidas donde la política activa elige distinto de la alternativa. Por cada contraste se selecciona un punto por partida mediante un hash fijado antes de mirar el desenlace y hasta ${data.forksPerMatch} partidas por enfrentamiento y contraste. Cada bifurcación reproduce el mismo reparto y valida el punto de intervención, sustituye una sola acción y vuelve a usar las mismas políticas para el resto. El orden del mazo está disponible para reproducir al motor y sigue oculto a las políticas, incluso a Oracle.</p>
    ${runs.map(run => table(`Bifurcaciones del preliminar corregido · ${run.suite}`, [
      'Intervención alternativa', 'Partidas elegibles', 'Bifurcaciones', 'Mejoró la acción original',
      'Empeoró la acción original', 'Efecto original − alternativo', 'IC 95 % aproximado'
    ], run.forks.map(fork => [
      pretty(fork.kind), count(fork.eligible), count(fork.games), count(fork.improved), count(fork.worsened),
      points(fork.estimate), fork.improved + fork.worsened === 0 ? 'Sin desenlaces discordantes' : interval(fork)
    ]))).join('')}
    <p>Las estimaciones son condicionales a que exista discrepancia. No estiman el efecto de jugar toda una partida sin historial. Cambiar la acción declarada puede dejar intacta la acción efectiva, por ejemplo si un pase acaba en pegado forzoso. Los intervalos agrupan por semilla y son frágiles cuando cambian pocos desenlaces.</p>
  </section>`;
}

function oracleSection(data) {
  return `<section><h2>Oracle como control de información exacta</h2>
    <p>Oracle recibe una copia de la mano rival actual exclusivamente en el laboratorio. Usa esa información para quitar de las salidas las cartas en poder del rival y comprobar si un pago le permite ligar, pegar o ganar. Comparte el evaluador y los pesos corregidos, y no consulta el orden del mazo. Su puntuación estima el efecto de darle esa información a este evaluador. Un resultado adverso significa que sus decisiones con certeza fueron peores en esos enfrentamientos. Un jugador que pudiera alternar entre políticas seguiría teniendo otras opciones.</p>
    ${table('Oracle en los repartos independientes', ['Rival', 'Partidas', 'Victorias', 'Derrotas', 'Empates',
      'Puntuación de Oracle sobre 50 %', 'IC 95 % por reparto'], data.oracle.map(item =>
      [item.id, count(item.games), count(item.wins), count(item.losses), count(item.ties),
        points(item.estimate), interval(item)]))}
    <p>Oracle está fuera del registro de estrategias legítimas y del juego del navegador. El motor rechaza su participación salvo que se active el laboratorio. Las políticas sombra reciben las observaciones ordinarias incluso cuando la partida incluye un participante privilegiado.</p>
  </section>`;
}

function decision(data) {
  const fixed = findRun(data, 'corregido');
  const comparison = run => run.comparisons.find(edge => edge.label === 'L3 contra L2');
  const holdouts = [findRun(data, 'independiente-1'), findRun(data, 'independiente-2')];
  const effects = holdouts.map(comparison);
  const bestSupported = fixed.comparisons.filter(edge => edge.lower >= data.threshold && edge.lower !== null)
    .filter(edge => holdouts.every(run => run.comparisons.find(other => other.label === edge.label)?.lower >= data.threshold));
  const l1 = fixed.telemetry.L1;
  const l3 = fixed.telemetry.L3;
  const oracle = data.oracle.find(item => item.id === 'L4');
  const memoryFork = fixed.forks.find(item => item.kind === 'historia/L3');
  const localEvidence = memoryFork
    ? ` Al bifurcar ${count(memoryFork.games)} decisiones discordantes de L3 en el preliminar corregido, la acción con historial mejoró ${count(memoryFork.improved)} desenlaces y empeoró ${count(memoryFork.worsened)}. El cambio medio fue ${points(memoryFork.estimate)}, con IC 95 % ${interval(memoryFork)}.`
    : '';
  return `<section><h2>Diagnóstico y decisión de escala</h2>
    <p>Con el evaluador fijo, eliminar el historial del propio L1 cambió ${percent(l1.actionChanged / l1.alternatives)} de sus elecciones con alternativas y hacerlo en L3 cambió ${percent(l3.actionChanged / l3.alternatives)}. Estas son tasas de acción. Su valor en puntuación se estima por separado.${localEvidence} En los dos controles independientes, la ventaja directa estimada de L3 frente a L2 fue ${points(effects[0]?.estimate)} y ${points(effects[1]?.estimate)}. Oracle anotó ${points(oracle.estimate)} sobre el 50 % en su enfrentamiento directo contra L4, con IC 95 % ${interval(oracle)}.</p>
    <p><strong>${bestSupported.length ? 'Hay un contraste listo para confirmación.' : 'La evidencia aún no muestra una ganancia práctica replicada entre niveles.'}</strong>
    ${bestSupported.length
      ? `El umbral original de ${points(data.threshold)} quedó respaldado en el preliminar corregido y ambos controles independientes para ${escape(bestSupported.map(edge => edge.label).join(', '))}. Una tanda de 100,000 puede confirmar ese contraste con semillas nuevas y tamaño fijado antes de medirlo.`
      : `El simulador ya puede ejecutar una tanda de 100,000. Para que responda a la pregunta central, conviene fijar de antemano pocos contrastes primarios, separar el historial del cambio de método y asignar el presupuesto por número de repartos independientes e intervalo objetivo. Mantener la matriz completa y repartir por igual entre todas las variantes volvería a diluir el número de repartos por contraste.`}</p>
    <p>Los resultados de Oracle indican que la información exacta por sí sola tampoco asegura una mejora en estas reglas de decisión. Una comparación directa entre niveles y una intervención de una sola acción responden a preguntas diferentes. La primera mide políticas completas. La segunda mide el efecto local del historial o de una acción alternativa dentro de la política que realmente jugaba. Los resultados siguen condicionados a estas heurísticas y a este protocolo de juego.</p>
  </section>`;
}

export function renderPhase2(data) {
  const total = data.summaries.reduce((sum, item) => sum + item.games, 0);
  return `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Segunda fase del experimento de Conquián</title>
  <style>
  :root{color:#1a2835;background:#f3f6fa;font:16px/1.58 system-ui,sans-serif}body{margin:0}main{max-width:1110px;margin:auto;padding:32px 20px 56px}
  h1,h2{line-height:1.2}h1{font-size:clamp(2rem,5vw,3.3rem);letter-spacing:-.04em;margin:.3em 0}
  section{background:white;border:1px solid #d6e0e9;border-radius:12px;padding:clamp(15px,3.3vw,32px);margin-top:24px}
  p{max-width:88ch}a{color:#11508e}.muted{color:#476077}.scroll{overflow:auto;margin:18px 0}
  table{width:100%;border-collapse:collapse;font-size:.88rem;font-variant-numeric:tabular-nums}
  caption{text-align:left;font-weight:700;margin-bottom:7px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #d6e0e9}
  thead th{background:#e7eff7}tbody tr:nth-child(even){background:#f6f9fb}summary{cursor:pointer;font-weight:650}
  </style></head><body><main><header><h1>El valor de saber más en Conquián</h1>
  <p class="muted">Segunda fase · ${count(total)} partidas principales nuevas · corrección terminal, telemetría sombra, bifurcaciones y Oracle</p></header>
  ${decision(data)}${correctionSection(data)}${crossRuns(data)}${telemetrySection(data)}${forkSection(data)}${oracleSection(data)}
  <section><h2>Datos y reproducción</h2>
    <p>Las tandas originales se conservaron como archivos separados. Este reporte se genera con <code>node simulator/phase2.mjs --workers 4</code>. Los JSON de cada suite incluyen comparaciones, detalles de las bifurcaciones y métricas exportables. El reporte se puede leer sin descargar recursos externos.</p>
    <ul>${data.summaries.map(item => `<li>${escape(cohortNames[item.label])} · ${escape(item.suite)} · ${count(item.games)} partidas
      · <a href="${escape(item.summary)}">JSON</a> · <a href="${escape(item.csv)}">CSV</a></li>`).join('')}</ul>
    <p><a href="analisis.json">Análisis consolidado</a> · <a href="../auditoria.html">Auditoría de la primera fase</a> · <a href="../reporte.html">Resultados originales</a></p>
  </section></main></body></html>`;
}
