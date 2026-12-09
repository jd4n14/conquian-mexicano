import { cards, countMeldedCards, isValidMeld, mergeAdjacentRuns, deal, rng, choices, uses, pairs, mark } from './rules.mjs';
import { isOracle, oracleDecision } from './oracle.mjs';

export function observe(state, seat) {
  const copy = melds => melds.map(({ type, cards: exposed }) => ({ type, cards: [...exposed] }));
  return {
    hand: [...state.hands[seat]],
    ownMelds: copy(state.melds[seat]),
    rivalMelds: copy(state.melds[1 - seat]),
    rivalSize: state.hands[1 - seat].length,
    stockSize: state.stock.length,
    center: state.center,
    source: state.source,
    turn: state.turns
  };
}

export function assertState(state) {
  const exposed = state.melds.flat();
  const locations = [...state.hands.flat(), ...state.stock, ...state.dead,
    ...exposed.flatMap(meld => meld.cards.map(card => card.index))];
  if (state.center !== null) locations.push(state.center);
  if (locations.length !== 40 || new Set(locations).size !== 40 ||
      locations.some(id => !Number.isInteger(id) || !cards[id])) {
    throw new Error('Se violó la conservación de las 40 cartas');
  }
  if (exposed.some(meld => isValidMeld(meld.cards).type !== meld.type)) {
    throw new Error('Liga inválida en mesa');
  }
}

function stranded(hand, melds, dead) {
  const held = mark(hand);
  const unavailable = mark(dead);
  for (const meld of melds.flat()) {
    for (const card of meld.cards) unavailable[card.index] = 1;
  }
  const blocked = new Uint8Array(40);
  const live = new Uint8Array(40);
  for (let id = 0; id < 40; id++) {
    for (const [a, b] of pairs[id]) {
      if (!held[a] || !held[b]) continue;
      if (unavailable[id]) blocked[a] = blocked[b] = 1;
      else if (!held[id]) live[a] = live[b] = 1;
    }
  }
  return hand.filter(id => blocked[id] && !live[id]).length;
}

export function play({ seed, first, players, exchange = false, verify = false, trace = false,
  randomFactory = rng, laboratory = false, observers, intervention }) {
  const stock = deal(randomFactory(seed));
  const state = {
    hands: [stock.splice(0, 8), stock.splice(0, 8)],
    stock, melds: [[], []], dead: [], center: null, source: null, turns: 0
  };
  return run({ state, first, players, exchange, verify, trace, laboratory, observers, intervention });
}

// A continuation accepts only a hypothetical world supplied by its caller.
export function continueGame({ obs, world, phase, action, players, verify = false }) {
  if (!['center', 'discard', 'hang'].includes(phase)) throw new Error('Fase de continuación inválida');
  const copy = groups => groups.map(({ type, cards: group }) => ({ type, cards: [...group] }));
  const state = {
    hands: [[...obs.hand], [...world.rival]], stock: [...world.stock], dead: [...world.dead],
    melds: [copy(obs.ownMelds), copy(obs.rivalMelds)], center: obs.center, source: obs.source, turns: obs.turn
  };
  return run({ state, first: phase === 'hang' ? 1 : 0, players, verify, fast: true, resume: { phase, action } });
}

function run({ state, first, players, exchange, verify, trace, laboratory, observers, intervention, fast, resume }) {
  const oracleSeats = players.map(isOracle);
  if (!laboratory && oracleSeats.includes(true)) throw new Error('Oracle solo está habilitado en el laboratorio');
  const statistics = players.map(() => ({
    melds: 0, attachments: 0, discarded: 0, helpful: 0, defensive: 0,
    stranded: 0, discardDecisions: 0, decisions: 0, memory: 0, evidence: 0, observed: 0, revisions: 0,
    exact: 0, sampled: 0, hypotheses: 0, rollouts: 0, planned: 0, nanos: 0, observationNanos: 0, improved: 0, worsened: 0, hist: {}, contexts: {}
  }));
  const events = [];
  let winner = null;
  let end = 'stock-no-offer';
  let ordinal = 0;
  let intervened = false;
  let atResume = Boolean(resume);

  function finish() {
    const scores = state.melds.map(countMeldedCards);
    if (verify && (winner === null ? state.stock.length > 0 || scores.some(score => score >= 9) :
        scores[winner] !== 9 || scores[1 - winner] >= 9)) {
      throw new Error('Resultado incompatible con el estado final');
    }
    if (intervention && !intervened) throw new Error('La bifurcación no alcanzó la decisión prevista');
    return { winner, turns: state.turns, scores, end, statistics, events };
  }

  function emit(kind, seat, card, extra = {}) {
    if (fast && !verify) return;
    const event = { kind, card, turn: state.turns, ...extra };
    players.forEach((player, target) => {
      if (kind === 'exchange' && seat !== target) return;
      if (player.remembers) {
        const obs = observe(state, target);
        const start = process.hrtime.bigint();
        player.observe({ ...event, own: seat === target }, obs);
        statistics[target].observationNanos += Number(process.hrtime.bigint() - start);
      }
    });
    if (observers) {
      for (const target of [0, 1]) {
        if (kind !== 'exchange' || seat === target) {
          observers.observe(target, { ...event, own: seat === target }, observe(state, target));
        }
      }
    }
    if (trace) events.push({ ...event, seat });
    if (verify) assertState(state);
  }

  function decide(seat, phase, actions) {
    if (atResume && phase === resume.phase) {
      atResume = false;
      const action = actions[resume.action];
      if (!action) throw new Error('Acción de continuación inválida');
      return { action };
    }
    const obs = observe(state, seat);
    if (fast) return players[seat].decide(obs, phase, actions);
    const stats = statistics[seat];
    for (const action of actions) {
      if (action.updated) Object.freeze(action.updated);
      Object.freeze(action);
    }
    Object.freeze(actions);
    const start = process.hrtime.bigint();
    ordinal++;
    const proposed = oracleSeats[seat] ? oracleDecision(players[seat], obs, phase, actions, state.hands[1 - seat]) :
      players[seat].decide(obs, phase, actions);
    let decision = proposed;
    const nano = Number(process.hrtime.bigint() - start);
    const bucket = Math.floor(Math.log2(Math.max(1, nano)) * 8);
    stats.hist[bucket] = (stats.hist[bucket] || 0) + 1;
    stats.nanos += nano;
    stats.decisions++;
    if (intervention?.ordinal === ordinal) {
      const signature = decisionKey(obs, phase, actions);
      if (seat !== intervention.seat || signature !== intervention.signature ||
          actions.indexOf(proposed.action) !== intervention.original || !actions[intervention.replacement]) {
        throw new Error('La bifurcación divergió antes del punto de intervención');
      }
      intervened = true;
      decision = { ...proposed, action: actions[intervention.replacement] };
    }
    const { action, baseline, memory = 0, evidence = 0, observed = 0, mode, hypotheses = 0, changed = false } = decision;
    if (!actions.includes(action) || (baseline && !actions.includes(baseline)) ||
        (decision.withoutInference && !actions.includes(decision.withoutInference))) {
      throw new Error('La estrategia devolvió una acción ilegal');
    }
    stats.memory += memory;
    stats.evidence += evidence;
    stats.observed += observed;
    stats.revisions += Number(changed);
    stats.hypotheses += hypotheses;
    stats.rollouts += decision.rollouts ?? 0;
    stats.planned += Number(Boolean(decision.rollouts));
    if (mode) {
      stats[mode]++;
      const rival = countMeldedCards(obs.rivalMelds) >= 6 ? '6+' : '0–5';
      const key = `${phase}/${rival}/${decision.difficult ? 'crítica' : 'ordinaria'}`;
      const context = stats.contexts[key] ??= { calls: 0, changed: 0 };
      context.calls++;
      context.changed += Number(changed);
    }
    if (observers && actions.length > 1) {
      observers.decide({ ordinal, seat, phase, actions, obs: observe(state, seat), original: actions.indexOf(action) });
    }
    if (trace && actions.length > 1) {
      const describe = option => option?.card ?? (option?.kind === 'meld'
        ? option.group.cards.map(card => card.index)
        : option?.kind === 'attach' ? option.updated.map(card => card.index) : option?.kind);
      events.push({
        kind: 'decision', phase, seat, turn: state.turns, center: obs.center,
        hand: obs.hand, chosen: describe(action), baseline: describe(baseline),
        mode, estimates: decision.estimates, changed, difficult: decision.difficult,
        withoutInference: describe(decision.withoutInference), own: countMeldedCards(obs.ownMelds),
        rival: countMeldedCards(obs.rivalMelds), source: obs.source, options: actions.length,
        stock: obs.stockSize
      });
    }
    return decision;
  }

  function offer(seat, card, source) {
    state.center = card;
    state.source = source;
    emit(source, seat, card);
  }

  function retire(seat, kind) {
    const card = state.center;
    state.dead.push(card);
    state.center = null;
    state.source = null;
    emit(kind, seat, card);
  }

  function pay(seat) {
    const hand = state.hands[seat];
    if (!hand.length) return;
    const stats = statistics[seat];
    const { action, baseline, withoutInference } = decide(seat, 'discard', hand.map(card => ({ kind: 'discard', card })));
    if (!fast) {
      stats.discardDecisions++;
      // Count retained cards whose only available two-card routes need a dead card.
      const held = hand.filter(id => id !== action.card);
      stats.stranded += stranded(held, state.melds, state.dead);
      const rival = 1 - seat;
      const helpful = id => uses(id, state.hands[rival], state.melds[rival]);
      if (withoutInference && withoutInference !== action) {
        const difference = Number(helpful(withoutInference.card)) - Number(helpful(action.card));
        stats.improved += Number(difference > 0);
        stats.worsened += Number(difference < 0);
      }
      stats.discarded++;
      if (helpful(action.card)) stats.helpful++;
      else if (baseline && baseline !== action && helpful(baseline.card)) stats.defensive++;
    }
    hand.splice(hand.indexOf(action.card), 1);
    offer(seat, action.card, 'discard');
  }

  function take(seat, action) {
    const score = statistics[seat];
    const melds = state.melds[seat];
    if (action.kind === 'meld') {
      state.hands[seat] = state.hands[seat].filter(id => !action.group.needs.includes(id));
      melds.push({ cards: [...action.group.cards], type: action.group.type });
      score.melds++;
    } else {
      melds[action.index].cards = [...action.updated];
      score.attachments++;
    }
    mergeAdjacentRuns(melds);
    const center = state.center;
    state.center = null;
    state.source = null;
    emit('take', seat, center);
    if (countMeldedCards(melds) >= 9) {
      winner = seat;
      end = 'nine';
      return true;
    }
    if (!state.stock.length) {
      end = 'stock-after-take';
      return true;
    }
    pay(seat);
    return false;
  }

  if (verify) assertState(state);
  if (exchange) {
    const exchanged = state.hands.map((hand, seat) =>
      decide(seat, 'exchange', hand.map(card => ({ kind: 'exchange', card }))).action.card);
    state.hands.forEach((hand, seat) => {
      hand.splice(hand.indexOf(exchanged[seat]), 1, exchanged[1 - seat]);
    });
    emit('exchange', 0, exchanged[0]);
    emit('exchange', 1, exchanged[1]);
  }

  let seat = first;
  let resumedTurn = Boolean(resume && resume.phase !== 'discard');
  if (resume?.phase === 'discard') {
    pay(seat);
    seat = 1 - seat;
  }
  while (true) {
    if (!resumedTurn) state.turns++;
    if (state.turns > 80) throw new Error('La partida excedió el límite de turnos');
    let ownDraw = resumedTurn && state.source === 'draw';
    resumedTurn = false;
    while (true) {
      if (state.center === null) {
        if (!state.stock.length) break;
        ownDraw = true;
        offer(seat, state.stock.pop(), 'draw');
      }
      const actions = choices(state.center, state.hands[seat], state.melds[seat]);
      // The opponent has already tried to pass at a saved hang decision.
      let action = atResume && resume.phase === 'hang' ? actions.at(-1) : decide(seat, 'center', actions).action;
      if (action.kind === 'pass') {
        const attach = actions.find(option => option.kind === 'attach');
        if (attach && ownDraw) {
          const hang = [{ kind: 'hang' }, { kind: 'allow' }];
          if (decide(1 - seat, 'hang', hang).action.kind === 'hang') {
            emit('hang', 1 - seat, state.center);
            action = attach;
          }
        } else if (attach) {
          // El navegador obliga a pegar al intentar rechazar una oferta entrante.
          action = attach;
        }
      }
      if (action.kind !== 'pass') {
        if (take(seat, action)) return finish();
        break;
      }
      if (ownDraw) {
        state.source = 'pass';
        emit('pass', seat, state.center);
        break;
      }
      retire(seat, 'reject');
    }
    if (state.center === null && !state.stock.length) break;
    seat = 1 - seat;
  }
  return finish();
}


export function decisionKey(obs, phase, actions) {
  return JSON.stringify([phase, obs.turn, obs.center, obs.source, obs.stockSize, obs.hand, obs.rivalSize,
    obs.ownMelds.map(meld => meld.cards.map(card => card.index)),
    obs.rivalMelds.map(meld => meld.cards.map(card => card.index)),
    actions.map(action => [action.kind, action.card, action.index, action.group?.needs])]);
}
