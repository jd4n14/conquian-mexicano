const formatter = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
const timeFormat = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 4 });
const number = value => formatter.format(value);
const percent = value => `${number(value * 100)} %`;
const points = value => `${value > 0 ? '+' : ''}${number(value * 100)} pp`;
const band = value => value ? `[${points(value.lower)}, ${points(value.upper)}]` : '—';
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const profileNames = { H0: 'Heurística · sin descartes', H5: 'Heurística · últimos cinco',
  HT: 'Heurística · todos', HO: 'Heurística · Oracle', P0: 'Continuaciones · sin descartes',
  P5: 'Continuaciones · últimos cinco', PT: 'Continuaciones · todos', PO: 'Continuaciones · Oracle' };
const spell = name => ({ oros: 'oros', copas: 'copas', bastos: 'bastos', espadas: 'espadas' }[name] ?? name);

function table(label, columns, rows) {
  return `<div class="scroll"><table><caption>${escape(label)}</caption><thead><tr>${columns.map(col =>
    `<th scope="col">${escape(col)}</th>`).join('')}</tr></thead><tbody>${rows.map(row =>
    `<tr><th scope="row">${escape(row[0])}</th>${row.slice(1).map(value => `<td>${escape(value)}</td>`).join('')}</tr>`
  ).join('')}</tbody></table></div>`;
}

function verdict(row, practical) {
  if (row.lower >= practical) return 'Ventaja práctica respaldada';
  if (row.lower > 0) return 'Dirección positiva, magnitud práctica incierta';
  if (row.upper < 0) return 'Dirección negativa';
  if (row.lower > -practical && row.upper < practical) return 'Dentro del margen práctico';
  return 'Evidencia insuficiente';
}

function forest(rows) {
  const width = 740;
  const left = 290;
  const span = width - left - 24;
  const minimum = Math.floor(Math.min(0, ...rows.map(row => row.lower)) * 100 / 2) * 2;
  const maximum = Math.ceil(Math.max(0, ...rows.map(row => row.upper)) * 100 / 2) * 2;
  const at = value => left + (value * 100 - minimum) * span / (maximum - minimum);
  return `<figure><figcaption>Contrastes principales e intervalos simultáneos</figcaption>
  <svg viewBox="0 0 ${width} 190" role="img" aria-label="Puntos de puntuación e intervalos por contraste">
  <line x1="${at(0)}" x2="${at(0)}" y1="14" y2="155" stroke="#7990a1" stroke-dasharray="4 4"/>
  ${rows.map((row, i) => {
    const y = 34 + 47 * i;
    return `<text x="4" y="${y + 4}">${escape(row.key)}</text><line x1="${at(row.lower)}" x2="${at(row.upper)}" y1="${y}" y2="${y}" stroke="#175777" stroke-width="3"/><circle cx="${at(row.estimate)}" cy="${y}" r="6" fill="#175777"/>`;
  }).join('')}
  <line x1="${left}" x2="${width - 24}" y1="155" y2="155" stroke="#7990a1"/>
  ${Array.from({ length: (maximum - minimum) / 2 + 1 }, (_, i) => minimum + i * 2).map(value =>
    `<text x="${at(value / 100)}" y="177" text-anchor="middle">${value} pp</text>`).join('')}</svg></figure>`;
}

function evidenceCase(item, name, index) {
  const action = item.action?.detail;
  const actionName = choice => choice ? [
    { discard: 'pagar', pass: 'pasar', attach: 'pegar', meld: 'ligar', allow: 'dejar pasar', hang: 'ahorcar' }[choice.type],
    ...choice.cards.map(id => { const [rank, suit] = id.split('_'); return `${rank} de ${spell(suit)}`; })
  ].join(' ') : '—';
  const risk = action?.risks;
  const outcomes = item.original ?? item.scores;
  return `<details><summary>${escape(item.kind)} · semilla ${item.seed}</summary>
    <p>${escape(item.ids.join(' frente a '))}, rotación ${item.rotation}. Marcador original por asiento ${escape(outcomes.join('–'))}.${item.alternative ?
      ` Marcador tras cambiar solo la decisión ${item.action.ordinal}, ${escape(item.alternative.join('–'))}.` : ''}</p>
    ${action ? `<p>Turno ${action.turn}, ${action.stock} cartas en el mazo. Acción original ${escape(actionName(action.original))}. Alternativa ${escape(actionName(action.alternative))}.${risk ?
      ` El rival ${risk.original.use ? 'podía' : 'no podía'} usar el pago original y ${risk.alternative.use ? 'podía' : 'no podía'} usar el alternativo de inmediato.` : ''}</p>` : ''}
    <p><code>node simulator/phase3.mjs --replay ${name}:${index + 1}</code></p></details>`;
}

function auditSection(audit) {
  const groups = item => Object.entries(item.groups).map(([name, n]) => [name, number(n)]);
  return `<section><h2>Qué falló en las decisiones de la fase 2</h2>
    <p>Se reprodujeron las ${number(audit.oracle.losses)} derrotas de Oracle en las dos cohortes de la fase 2. En cada decisión con alternativas se calculó además la elección de L4 sobre la observación de Oracle como jugador ordinario. En orden cronológico se probó cada discrepancia como intervención de una sola acción hasta encontrar la primera que evitara la derrota. Se mantuvieron el reparto, la política Oracle después de la intervención y la política del rival. Se probaron ${number(audit.oracle.attempted)} sustituciones y se evitaron ${number(audit.oracle.rescued)} derrotas. Es una auditoría retrospectiva con selección por desenlace y no estima qué habría ganado L4 como política completa.</p>
    ${table('Clasificación de las derrotas de Oracle', ['Mecanismo observable', 'Derrotas'], groups(audit.oracle))}
    <p>En 149 derrotas rescatables, el pago real de Oracle daba al rival menos oportunidad inmediata que el pago alternativo. La alternativa podía exponer una liga y aun así mejorar el resultado. Esta evidencia cuestiona identificar «el rival puede usarla» con «cederla es peor para el desenlace». Los casos sin rescate no identifican una causa única.</p>
    ${audit.oracle.examples.map((item, index) => evidenceCase(item, 'oracle', index)).join('')}
    <h3>Bifurcaciones donde ayudó quitar el historial</h3>
    <p>Se reprodujeron los ${number(audit.history.cases)} registros adversos de las suites corregidas. Se comparó la capacidad real de usar o ganar con cada pago antes de seguir la rama, con la mano rival reservada al análisis posterior. Un riesgo menor en ese turno tampoco aseguró una rama mejor en estos casos.</p>
    ${table('Clasificación de las bifurcaciones adversas archivadas', ['Relación entre pagos', 'Registros'], groups(audit.history))}
    ${audit.history.examples.map((item, index) => evidenceCase(item, 'history', index)).join('')}
  </section>`;
}

function weights() {
  return `<section><h2>Auditoría del evaluador compartido</h2>
    ${table('Términos que intervienen en una decisión', ['Componente', 'Fórmula o supuesto', 'Límite o conflicto'], [
      ['Avance ofensivo', '+1.8 por carta ligada, 100 para la novena inmediata mientras queda mazo. Anticipa el mejor pago tras ligar.', 'El avance lineal no distingue cuánto vale llegar a ocho según sus salidas. Busca un pago, no una secuencia posterior.'],
      ['Fuerza de mano', '+1.85 por carta propia ponderado por la probabilidad de al menos una salida. Hasta cuatro extracciones con ajuste según el perfil.', 'Un mismo futuro favorable puede beneficiar a varias cartas del cálculo. Los extremos de ligas existentes quedan fuera de la continuación ofensiva.'],
      ['Afinidad', '+0.045 por compañero de rango o palo, con tope de dos; −0.001 por posición en la secuencia.', 'Se suma afinidad aun con las salidas reales bloqueadas. Sirve para desempatar pero puede preservar un par inviable.'],
      ['Riesgo de ofrecer', '−1.7 por probabilidad de uso y −4.2 por probabilidad de victoria rival inmediata.', 'Una victoria posible también cuenta como uso. “Puede usar” no predice que el rival acepte ni cómo seguirá la partida.'],
      ['Incertidumbre', 'L3 aproxima la unión de pares como si fueran independientes. La evidencia vigente de rechazos usa un descuento de 0.72. L4 enumera hasta 96 manos o toma 64 muestras ponderadas.', 'Los pares comparten cartas. El cálculo básico puede ignorar ligas ganadoras alternativas si hay pegado público. La certeza de Oracle corrige esas probabilidades pero mantiene los mismos incentivos.'],
      ['Terminal', 'Victoria vale 1, empate ½, derrota 0. El ahorcamiento con el mazo vacío permite resolver la oferta.', 'Esta regla corrigió la posición terminal de la auditoría, pero no cambió los 20,000 desenlaces repetidos de la fase 2.']
    ])}
    <p>El experimento conserva estos pesos. Para aislar memoria, los tres perfiles legítimos usan el modo probabilístico de L3 y desactivan las señales de comportamiento del rival en ambos evaluadores. La única manipulación legítima es la cantidad de descartes recordados. Oracle tiene todos los descartes y recibe la mano rival actual por el canal de laboratorio. El rival de control es siempre el L3 estándar de la fase 2. <a href="../../simulator/strategy.mjs">Evaluador heurístico</a> · <a href="../../simulator/opponent.mjs">Modelo de riesgo</a></p>
  </section>`;
}

function method(data) {
  return `<section><h2>Diseño, mundos hipotéticos y presupuesto</h2>
    <p>Se cruzaron dos evaluadores con cuatro perfiles de información, sin descarte recordado, cinco recientes, todos y Oracle. Cada perfil jugó contra el mismo L3, con cuatro rotaciones por reparto para alternar asiento y primer turno. El cambio inicial se omitió en todos los tratamientos. El resultado se puntúa con 1 por victoria, ½ por empate y 0 por derrota. Las rotaciones son mediciones repetidas de un reparto y no aumentan el número de muestras independientes.</p>
    <p>En cada decisión con alternativas se muestrean las identidades desconocidas sin reemplazo, respetando mano propia, cartas públicas, descartes recordados, tamaños de zonas y, solo para Oracle, la mano rival exacta. Cada mundo incluye asignación a mano, mazo ordenado al azar y descartes olvidados. Los mundos se comparten entre acciones. Tras imponer cada acción legal, el motor original ejecuta hasta un ganador o tablas con la misma política ligera para ambos asientos. Esa política baja la liga legal de mayor ganancia, paga por afinidad y responde al ahorcamiento con la mesa visible. Se elige la media más alta y se conserva la acción heurística si empata. Una victoria propia inmediata se resuelve de forma exacta. El cambio inicial no forma parte de las continuaciones. <a href="../../simulator/rollout.mjs">Muestreo y política de continuación</a> · <a href="../../simulator/engine.mjs">Motor compartido</a></p>
    <p>El planificador solo recibe la observación permitida y su memoria. Sus semillas se derivan por separado de las del reparto. La mano exacta de Oracle no revela la secuencia futura. La auditoría y las bifurcaciones realizadas sobre el mazo archivado utilizan esa secuencia solo para repetir la partida en el motor.</p>
    <p>Desarrollo usó ${data.development.length} repartos con conservación activada. Calibración usó otros ${data.calibration.seeds.length} repartos y eligió el menor número de mundos a menos de ${points(data.calibration.tuning.tolerance)} de la mejor puntuación estimada con ${data.settings.benchmarkSamples} mundos independientes. Los artefactos guardan las listas de semillas. Se verificó que las tres etapas no compartieran semillas entre sí ni con la fase 2.</p>
    ${table('Calibración fuera de validación', ['Mundos por acción', 'Estados', 'Estimación en mundos independientes', 'Acciones distintas de heurística'],
      data.calibration.tuning.rows.map(row => [row.samples, row.count, percent(row.heldOutScore), row.changed]))}
    <p>La dispersión por reparto de calibración se usó para dimensionar la validación antes de ver sus resultados. El objetivo fue semiancho de ${points(data.validation.size.target)} en tres contrastes principales con ajuste de Bonferroni para un nivel familiar del 95 %. El tamaño final fue ${data.validation.size.chosen}, con límite de ${data.validation.size.max}. El margen práctico de referencia es ${points(data.settings.practical)}. Los contrastes secundarios conservan IC individuales del 95 % y se interpretan como exploratorios.</p>
    ${table('Cálculo del presupuesto a partir de calibración', ['Contraste', 'Desviación por reparto', 'Repartos estimados'],
      data.validation.size.estimates.map(row => [row.key, points(row.sd).replace('+', ''), row.wanted]))}
  </section>`;
}

function results(data) {
  const validation = data.validation;
  const { practical } = data.settings;
  const [planning, memory, interaction] = validation.primary;
  const exact = validation.secondary.find(item => item.terms.PO && item.terms.PT);
  const oraclePlan = validation.secondary.find(item => item.terms.PO && item.terms.HO);
  return `<section><h2>Resultado principal</h2>
    <p><strong>Planificar con memoria completa mejoró ${points(planning.estimate)}</strong> frente a la heurística con la misma memoria, con intervalo simultáneo ${band(planning)}. El extremo inferior está por encima de cero y por debajo del margen práctico. Dentro del planificador, recordar todos los descartes frente a ninguno obtuvo ${points(memory.estimate)} ${band(memory)}. La interacción entre planificar y recordar fue ${points(interaction.estimate)} ${band(interaction)}. La estimación de la interacción es favorable y su intervalo todavía admite una contribución nula o adversa de la memoria.</p>
    <p>El resultado exploratorio más marcado fue Oracle. La mano exacta aportó ${points(exact.estimate)} ${band(exact)} dentro del planificador. Oracle con continuaciones ganó ${points(oraclePlan.estimate)} ${band(oraclePlan)} frente al Oracle heurístico, siempre ante el mismo L3. Apunta a que el evaluador determina cuánto valor se extrae de la información. La evidencia con descartes recordados sigue siendo menos concluyente que la de la mano exacta.</p>
    ${forest(validation.primary)}
    ${table('Tres contrastes primarios, ajustados por multiplicidad', ['Contraste', 'Diferencia', 'IC simultáneo', 'Interpretación'],
      validation.primary.map(row => [row.key, points(row.estimate), band(row), verdict(row, practical)]))}
    ${table('Contrastes secundarios exploratorios', ['Contraste', 'Diferencia', 'IC 95 % individual'],
      validation.secondary.map(row => [row.key, points(row.estimate), band(row)]))}
    ${table('Resultados y costo por perfil frente al mismo rival', ['Perfil', 'Partidas', 'Puntuación', 'Victorias', 'Empates', 'Derrotas',
      'Turnos medios', 'ms/decisión', 'p95 ms', 'Continuaciones'],
      validation.metrics.map(row => [profileNames[row.id], number(row.games), percent(row.score),
        percent(row.wins / row.games), percent(row.ties / row.games), percent(row.losses / row.games), number(row.turns),
        timeFormat.format(row.time), timeFormat.format(row.p95), number(row.rollouts)]))}
  </section>`;
}

function quality(data) {
  return `<section><h2>Calidad local y desenlace de la partida</h2>
    <p>Se eligió por hash un estado con alternativas por perfil y reparto de la submuestra de validación. Se seleccionó la jugada con el presupuesto calibrado y se revaluaron ambas acciones sobre ${data.settings.benchmarkSamples} mundos nuevos. También se repitió la partida principal con el mismo mazo real, cambiando solo esa acción. La puntuación de esa rama mide un efecto local sobre una trayectoria heurística. El torneo mide el efecto acumulado de usar el planificador como política en todas sus decisiones.</p>
    ${table('Planificación frente a heurística en el mismo estado', ['Información', 'Estados', 'Elección distinta', 'Valor en mundos nuevos',
      'Resultado con una sustitución', 'Mejores / peores'],
      data.validation.quality.map(row => [profileNames[row.id], row.states, row.changed,
        `${points(row.estimated.estimate)} ${band(row.estimated)}`, `${points(row.actual.estimate)} ${band(row.actual)}`, `${row.improved} / ${row.worsened}`]))}
    <p>Los rangos de estas dos medidas locales incluyen cero en los cuatro perfiles. Una prueba de una sola decisión puede dejar intacta una cadena de decisiones que solo es ventajosa cuando se aplica de forma repetida. Los mundos nuevos reducen el sesgo de seleccionar el máximo sobre las mismas muestras, pero conservan la misma política ligera de continuación.</p>
  </section>`;
}

function ties(data) {
  const validation = {};
  for (const profile of data.validation.metrics) {
    for (const [label, n] of Object.entries(profile.tieCauses)) validation[label] = (validation[label] ?? 0) + n;
  }
  const total = Object.values(validation).reduce((sum, n) => sum + n, 0);
  const archived = data.audit.ties;
  return `<section><h2>Por qué persisten las tablas</h2>
    <p>Se reprodujeron los ${number(archived.games)} empates del torneo corregido de la fase 2. En ${number(archived.endings['stock-no-offer'])} se agotó el mazo tras resolver ofertas sin una nueva carta útil y en ${number(archived.endings['stock-after-take'])} alguien tomó la última oferta sin llegar a nueve. En validación de fase 3 hubo ${number(total)} empates de ${number(data.validation.games)} partidas (${percent(total / data.validation.games)}).</p>
    ${table('Estado al agotarse el mazo', ['Diagnóstico verificable al cierre', 'Fase 2', 'Validación fase 3'],
      Object.entries(archived.groups).map(([label, n]) =>
        [label, `${number(n)} · ${percent(n / archived.games)}`, `${number(validation[label] ?? 0)} · ${percent((validation[label] ?? 0) / total)}`]))}
    <p>Las categorías de ocho en mesa buscan una extensión disponible en cualquiera de los asientos que llegaron a ocho. La localización se verifica contra tablero, manos y descartes al cierre. Son diagnósticos terminales, no una atribución causal a una jugada previa. Una carta útil atrapada o descartada al final pudo estar disponible en un turno anterior.</p>
    ${archived.examples.map((item, index) => evidenceCase(item, 'ties', index)).join('')}
  </section>`;
}

export function report(data) {
  return `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Fase 3 de Conquián · calidad de decisión</title><style>
  :root{font:16px/1.58 system-ui,sans-serif;color:#162532;background:#f4f7fa}body{margin:0}main{max-width:1120px;margin:auto;padding:32px 20px 60px}
  h1,h2,h3{line-height:1.2}h1{font-size:clamp(2.2rem,5vw,3.35rem);letter-spacing:-.04em;margin:.2em 0}p{max-width:91ch}
  section{background:white;border:1px solid #d6dfe9;border-radius:12px;padding:clamp(15px,3.5vw,32px);margin-top:24px}
  .scroll{overflow:auto;margin:20px 0}table{border-collapse:collapse;width:100%;font-size:.9rem;font-variant-numeric:tabular-nums}
  caption{text-align:left;font-weight:700;margin-bottom:8px}th,td{padding:8px 10px;text-align:left;border-bottom:1px solid #d6dfe9}
  thead th{background:#e5edf4}tbody tr:nth-child(even){background:#f7fafd}a{color:#075077}.muted{color:#456278}
  figure{max-width:740px;margin:24px 0}svg{display:block;width:100%}svg text{font:13px system-ui;fill:#354f61}
  summary{cursor:pointer;font-weight:650;margin-top:9px}code{background:#edf3f6;padding:.1em .25em}
  </style></head><body><main><header><h1>Calidad de decisión y valor de la información</h1>
  <p class="muted">Conquián · fase 3 · ${number(data.validation.seeds.length)} repartos independientes y ${number(data.validation.games)} partidas de validación</p></header>
  ${results(data)}${auditSection(data.audit)}${weights()}${method(data)}${quality(data)}${ties(data)}
  <section><h2>Alcance y siguiente contraste</h2>
    <p>La validación favorece la planificación para un jugador con memoria completa dentro del protocolo estudiado. El efecto marginal de memorizar descartes dentro del planificador y la interacción entre ambos factores siguen sin resolverse. La ventaja de Oracle con continuaciones es exploratoria y no establece un límite superior general. Su posición cambia al variar el evaluador frente al mismo rival.</p>
    <p>La decisión del planificador usa ${data.calibration.tuning.selected} mundos, una política ligera fija y una distribución uniforme condicionada. No modela cómo el patrón de juego del rival cambia la probabilidad de su mano. La memoria limitada permite ubicar descartes olvidados en distintas zonas hipotéticas. La validación usa un único L3 rival y una sola familia de mundos. No mide rendimiento humano, ni el efecto de un adversario adaptativo, ni la calidad de una política óptima.</p>
    <p>Para una confirmación enfocada, el contraste informativo principal es conservar la misma planificación y variar solo los descartes recordados. Conviene conservar la interacción como segunda pregunta y dimensionar la muestra para separar del cero el margen práctico elegido. Oracle con ambos evaluadores sirve como diagnóstico para comprobar que un cambio de razonamiento modifica el valor de la información perfecta.</p>
    <p><a href="analisis.json">Análisis y ejemplos en JSON</a> · <a href="validacion-partidas.csv">CSV de validación por partida</a> · <a href="../../simulator/README.md">Reproducción y metodología</a> · <a href="../fase2/reporte-fase2.html">Reporte de fase 2</a></p>
  </section></main></body></html>`;
}
