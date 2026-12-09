# Simulador experimental de Conquián

Ejecuta desde la raíz de este repositorio. Requiere Node.js 22 o posterior. El simulador, las pruebas y el reporte funcionan sin instalar paquetes.

```sh
node --test simulator/simulator.test.mjs
node simulator/cli.mjs --scale smoke --out /tmp/conquian-smoke
node simulator/cli.mjs --scale preliminar --seed 20261209 --workers 4
node simulator/cli.mjs --suite torneo --scale completo --out /tmp/conquian-completo
```

Las escalas son 100, 10 000 y 100 000 partidas **por suite**. `--suite ambos` ejecuta el torneo y el experimento de memoria, cada uno con su propio presupuesto. Usa `--games` para elegir un presupuesto distinto y `--strategies L0,L3,L4-selectivo` para personalizar el torneo. `--forget` y `--false-recall` cambian las tasas de los tratamientos correspondientes. `--threshold 0.02` fija el umbral práctico en dos puntos de puntuación por cada cien partidas. Usa `--help` para ver las demás opciones.

La primera tanda está archivada en `results/reporte.html`. La CLI guarda las nuevas ejecuciones en `results/ejecuciones` salvo que elijas otro directorio. Cada suite produce un JSON con agregados, intervalos, métricas y ejemplos, un CSV por enfrentamiento, otro de contrastes y un CSV con los resultados individuales. En el CSV de partidas, `a` y `b` identifican a los participantes, `first` indica quién abrió y `winner` vale `0` si ganó `a`, `1` si ganó `b` o queda vacío en tablas. Para controles del mismo nivel siguen siendo dos participantes distintos. La posición y el primer turno se alternan así.

| Rotación | Posición 0 | Abre |
| --- | --- | --- |
| 0 | A | A |
| 1 | B | A |
| 2 | A | B |
| 3 | B | B |

El presupuesto se distribuye entre enfrentamientos con una diferencia máxima de una partida. Si sobran partidas después de los bloques de cuatro, se usa un bloque parcial. Los contrastes usan las rotaciones disponibles en ambos tratamientos. Las semillas de reparto se repiten entre enfrentamientos y se usan como unidad de agrupación. Cada estrategia usa un generador distinto del generador de reparto. Su semilla interna deriva en una sola dirección de la semilla del reparto y la posición. L4 y L4-selectivo usan las mismas muestras cuando evalúan el mismo estado. Omitir una posterior no cambia las muestras en decisiones siguientes. El número de trabajadores mantiene los resultados deterministas. Las mediciones de tiempo varían entre ejecuciones. Para medir costo en un único hilo, usa `--workers 1`.

## Reglas y decisiones de implementación

`game.js` concentra los validadores originales. El cambio al juego web exporta esos validadores para Node y admite un generador opcional para barajar. Su interfaz, los temporizadores y la política de Don Ramiro siguen usando el flujo del navegador. Don Ramiro intentaba la primera liga que encontraba, luego probaba pegar y elegía el pago por aislamiento de la carta. La comparación experimental emplea un evaluador común de pares, cartas de salida, avance en mesa y riesgo de entregar cartas.

El motor sin interfaz reconstruye el protocolo de turnos con los mismos validadores. Reparte ocho cartas por lado, permite el cambio inicial con `--exchange`, mantiene la baraja española de cuarenta cartas y liga hasta nueve. Cuando llega una carta del rival se puede ligar, pegar o rechazar para voltear otra del mazo. Una carta volteada que pasa llega al rival, y solo un rechazo final la retira. Las cartas de pago se ofrecen al rival. Después de usar una carta se paga si queda mano, salvo cuando se ha ganado o se consumió la última carta con tablas. El mazo vacío no impide resolver una oferta aún pendiente. El motor admite todas las tercias que acepta la interfaz, incluidas las tres formas posibles de elegir dos cartas cuando queda disponible un cuarteto.

El navegador abre una ventana para ahorcar a Don Ramiro al pasar su propia carta y fuerza al jugador humano cuando intenta desprenderse de una carta compatible. El motor da a cualquiera de los dos lados la misma oportunidad de ahorcar una carta volteada que el rival intenta pasar. Cuando se rechaza una oferta entrante que se puede pegar, el motor fuerza el pegado igual que la interfaz. La estrategia de ahorcar es común a todos los tratamientos. No se simula el tiempo de reacción humana. Para la tanda entregada se usó «Saltar cambio», disponible en el juego. Activar el cambio lo ejecuta simultáneamente para ambos antes del primer turno, y cada lado deduce que su carta cedida pasó a la mano rival.

## Estrategias

| Identificador | Información adicional |
| --- | --- |
| L0 | Mano propia, ligas y estado público del momento. Reconoce pares, corridas, tercias, cuartetos y pegados. |
| L1 | Retiene descartes definitivos reconocidos en el momento como salidas relevantes para pares o ligas propios. Olvida los que pierden relevancia. |
| L2 | Registra tomas, pases, rechazos y pagos del rival. Las últimas seis señales compatibles con la mano actual dan evidencia blanda. Un cambio público de mano reduce la vigencia de señales previas. Una carta cedida en el cambio tiene ubicación confirmada hasta que se revela en mesa o se paga. |
| L3 | Registra los eventos observados y los descartes definitivos. Reconstruye qué cartas siguen fuera de la vista y estima disponibilidad ofensiva con un modelo hipergeométrico de hasta cuatro extracciones. Para defensa usa aproximaciones de pares posibles. |
| L4 | Construye la distribución sobre manos rivales compatibles con la observación presente. La verosimilitud reduce a 0.72 el peso de una mano por cada señal compatible con que pudo formar un par con la carta declinada o pagada. Evalúa riesgo de ligar y ganar en el acto. Enumera hasta 96 manos y usa 64 muestras uniformes con ponderación cuando hay más. |
| L4-selectivo | Activa la posterior cuando las dos mejores alternativas evaluadas por L3 difieren en 0.55 unidades o menos, o cuando el rival tiene al menos seis cartas ligadas y la victoria propia no está asegurada. |

La posterior se calcula a partir de señales vigentes al decidir. El riesgo ajusta el valor de pasar o pagar una carta. Para ligar o pegar se considera la continuación con el mejor pago disponible. Los parámetros del evaluador son heurísticos y permanecen fijos entre tratamientos. Las probabilidades son relativas al modelo de mano planteado, cuyo prior es uniforme dentro de las restricciones legítimas. El cálculo ignora preferencias ocultas del rival, correlaciones adicionales entre cartas y cambios futuros de política. Si el historial imperfecto deja un conjunto de manos incompatible, se usa la aproximación básica.

Las variantes de memoria experimentan con 3, 5, 10, 15 y todas las identidades de descarte. Conservan el resto de L3 para medir el efecto del registro de descartes.

- `recent` conserva los últimos descartes.
- `own` retiene salidas relevantes para la propia mano y las elimina cuando pierden relevancia.
- `rival` prioriza las identidades relacionadas por valor, cercanía de palo o pegado con señales públicas del rival.
- `group` favorece grupos recordados del mismo valor o palo. El límite se mide en cartas, aunque la selección sea por grupo. Los empates se resuelven por antigüedad.

El olvido omite un descarte elegible y el error sustituye su identidad por otra compatible con lo visible. Una exposición posterior puede corregir el falso recuerdo. En el tratamiento combinado se aplica primero el olvido y luego el error a los registros retenidos. Estas intervenciones se aplican al registro de descartes, dejando intacta la observación de la jugada actual. Las ablaciones quitan por separado el registro, las señales del rival o el ajuste probabilístico de L3. También hay una variante con descartes completos y evaluación básica.

## Métricas

- **Victoria, derrota y empate.** Proporción de partidas por participante. El resultado combinado asigna 1, 0 y ½, respectivamente.
- **Duración.** Posesiones del turno por partida. Rechazar una oferta y voltear del mazo pertenece a la misma posesión.
- **Combinaciones.** Ligas nuevas bajadas por participante y partida. Los pegados se registran por separado. Una fusión de corridas no suma una liga nueva.
- **Cartas bloqueadas.** Número de cartas conservadas tras un pago que participan en al menos un par con salida definitivamente descartada o expuesta y que carecen de otra espera de una carta del mismo tipo que siga disponible. Se promedia sobre decisiones de pago. Una misma carta puede contarse en pagos distintos.
- **Pagos aprovechables.** Fracción de pagos que el rival podía usar de inmediato para ligar o pegar. Se evalúa con el estado real exclusivamente en el colector.
- **Defensa efectiva.** Fracción de pagos cuyo descarte elegido era inocuo y cuya alternativa de mayor puntuación ofensiva era aprovechable por el rival. El efecto inmediato de L4 compara adicionalmente el descarte elegido con la decisión de su propio modelo básico en el mismo estado.
- **Latencia.** Media y percentiles p50, p95 y p99 del tiempo de cada llamada a la estrategia, en milisegundos. Los percentiles se estiman con histogramas log₂ de anchura 1/8 mediante el punto medio de cada intervalo. El tiempo de recibir y procesar observaciones se registra aparte por partida.
- **Información utilizada.** Cantidad de identidades de descarte recordadas, señales vigentes y eventos registrados antes de una llamada con alternativas, promediada por decisión. Una llamada sin alternativa aporta cero. El registro de eventos mide almacenamiento disponible para el modelo y no implica que todos los eventos influyeran en el resultado.
- **Costo de inferencia.** Llamadas exactas, llamadas Monte Carlo y número de hipótesis evaluadas. Se clasifican las revisiones por fase, dificultad y progreso rival.

Los intervalos del 95 % de victoria, derrota, empate y puntuación usan varianza agrupada por semilla y una aproximación t. Los niveles adyacentes se comparan en su enfrentamiento directo con referencia al 50 %. Los tratamientos de memoria y las ablaciones se comparan sobre idénticas condiciones frente a L0 y L3. Si menos de ocho semillas cambian algún resultado, se amplía el intervalo con una cota binomial unilateral del 95 % para la frecuencia de cambios por semilla completa. Como el cambio por semilla está acotado por un punto en ambos sentidos, esa frecuencia también acota la magnitud media. Un contraste es estadísticamente distinguible cuando su intervalo excluye cero. Se considera una mejora práctica respaldada cuando el límite inferior alcanza el umbral. Un intervalo completamente dentro de ±umbral respalda equivalencia práctica. Los contrastes son exploratorios, sin ajuste por multiplicidad. En particular, 10 000 partidas repartidas entre 60 enfrentamientos producen pocos repartos independientes por comparación.

## Extender el experimento

`rules.mjs` comparte el mazo y los validadores con el navegador. `engine.mjs` valida y ejecuta acciones, entrega observaciones, registra métricas y permite repetir con `trace: true` o comprobar conservación en cada transición con `verify: true`. `strategy.mjs` contiene los perfiles y el evaluador común. `opponent.mjs` enumera o muestrea las manos rivales. `experiment.mjs` programa y compara partidas. `report.mjs` presenta los cálculos sin acceso a información adicional.

Para agregar un tratamiento, registra un perfil en `strategy.mjs` y pásalo a `--strategies`. Si necesita una comparación emparejada contra un control, agrégalo a la suite de memoria. Una estrategia recibe una copia de la observación y las acciones legales. Debe devolver una de esas acciones. Los eventos son públicos o dirigidos solo a su destinatario. Mantén cualquier dato de verificación que requiera la mano rival o el mazo en el motor. Antes de cambiar una ponderación o umbral, registra la hipótesis y usa un conjunto de semillas distinto para confirmar el hallazgo.

## Segunda fase

```sh
node --test simulator/*.test.mjs
node simulator/phase2.mjs --workers 4
node simulator/phase2.mjs --render-only
```

La fase escribe en `results/fase2` y conserva el archivo original. Usa `--out` para elegir otro directorio. Permite reducir el presupuesto de cada suite con `--games` o `--oracle-games` y ajustar con `--forks` el máximo de bifurcaciones por enfrentamiento y contraste. Con `--render-only` el reporte se genera desde `analisis.json` sin correr partidas. La CLI general admite `--counterfactual`, `--forks` y `--prng mulberry32|xoshiro128ss`.

| Tanda | Evaluador | Generador | Repartos |
| --- | --- | --- | --- |
| Archivo original | Primera versión | Mulberry32 | Raíz 20261209 |
| Corrección | Terminal corregido | Mulberry32 | Mismas semillas y barajas que el archivo |
| Control de PRNG | Terminal corregido | xoshiro128** | Mismos identificadores de semilla y barajas distintas |
| Independientes | Terminal corregido | xoshiro128** | Raíces 3141592653 y 2718281828, sin repartos compartidos entre cohortes |
| Oracle | Terminal corregido | xoshiro128** | Dos conjuntos adicionales en las raíces independientes |

La corrección terminal aplica a todos los niveles. Una toma que gana se prefiere a las tablas. Cuando el mazo está vacío, una toma que asegura tablas tiene prioridad sobre un pase con valor igual o inferior. Los pesos de evaluación con cartas en el mazo se conservan. La opción interna `archivedEvaluator` se usa en la auditoría de las trazas originales, para reproducir la política con la que se guardaron.

La telemetría usa cinco políticas sombra por asiento. A todas se les proporciona el mismo historial legítimo de la trayectoria principal. Consulta la disponibilidad histórica de referencia en L4, registra si cada nivel accede al historial al computar las alternativas y calcula la acción y vector de puntuación del nivel con y sin historial, manteniendo la semilla de decisión. La política principal sigue resolviendo la jugada. La comparación entre niveles también mide efectos de su forma de usar los datos, mientras que quitar el historial dentro de un nivel mantiene fijo el evaluador.

Las bifurcaciones se ejecutan en el preliminar corregido. Se toma como máximo un punto por partida y contraste mediante muestreo por hash, y después se aplica el límite por enfrentamiento. Cada rama reconstruye el prefijo con las políticas y el reparto originales. Verifica asiento, acción original y firma del estado observable antes de sustituir una sola elección. A partir de ese punto vuelve a usar las mismas políticas. El resultado se interpreta únicamente sobre las discrepancias incluidas. Los JSON conservan cada bifurcación con su semilla, rotación, fase, asiento y cambio de puntuación.

Oracle es un adaptador experimental con una capacidad registrada por identidad. Solo el motor en modo laboratorio puede entregarle una copia de la mano rival. El resto de los perfiles y la telemetría reciben las observaciones ordinarias. Oracle usa las mismas ponderaciones y sustituye el modelo de mano rival por las cartas exactas. Queda fuera del registro ordinario de estrategias y del código del navegador. Su resultado mide el valor de usar esa información con el evaluador actual.

El control de PRNG usa xoshiro128** con estado inicializado por SHA‑256 y rangos enteros acotados por rechazo para el barajado y el muestreo. El flujo de mazo y los de memoria, inferencia y muestreo de auditoría permanecen separados. La primera fase y el escenario de corrección usan el modo Mulberry32 para conservar los repartos históricos. El juego del navegador sigue usando su propio `Math.random`.

## Tercera fase

```sh
node --test simulator/*.test.mjs
node simulator/phase3.mjs --workers 4
node simulator/phase3.mjs --render-only
node simulator/phase3.mjs --replay oracle:4
node simulator/phase3.mjs --replay history:2
```

La salida se guarda en `results/fase3` y los archivos de las fases anteriores son entradas de lectura. El reporte enlaza `analisis.json` y `validacion-partidas.csv`. `--out` permite escribir en otro directorio. Para comprobar la ejecución de extremo a extremo con menos partidas se puede usar `--max-deals 8 --development 2 --calibration 4`. Las repeticiones identifican una entrada mediante el grupo y su número, como `oracle:4`, `history:2` o `ties:1`. Se verifica el marcador de la partida original y de la rama cuando existe.

El diseño cruza la heurística de L3 con la planificación por continuaciones, cada una con cuatro perfiles de información. Para los perfiles legítimos se desactivan las señales de conducta y solo se cambia la retención de descartes. Oracle usa memoria completa y la mano real del rival. El modelo de los mundos hipotéticos asigna las cartas no identificadas a mano rival, mazo o descartes olvidados. Respeta los tamaños observables y retira las cartas conocidas. El orden hipotético se genera a partir de la semilla de la estrategia. El mazo verdadero se usa únicamente al jugar la partida principal o al reejecutar una bifurcación en el motor.

La política de continuación es fija para ambos asientos y se ejecuta con las reglas del motor normal. Todas las acciones disponibles se prueban contra los mismos mundos. La comparación local usa muestras independientes para medir la puntuación de la acción seleccionada. Además, sustituye una sola decisión durante la trayectoria heurística para medir el efecto real de esa decisión. Los resultados de esa intervención no estiman el efecto de cambiar de evaluador en todos los turnos.

Los repartos de desarrollo, calibración y validación se derivan de etiquetas distintas y se comprueba que no compartan semillas entre sí ni con las archivadas. Se prueban 6, 12 y 24 mundos por acción en calibración y se selecciona el menor presupuesto cerca de la mejor puntuación en mundos nuevos. La dispersión de los tres contrastes primarios observada en calibración fija el número de repartos de validación. Las cuatro rotaciones se promedian por reparto. Los IC primarios se ajustan por Bonferroni con una aproximación t y los secundarios son exploratorios.
