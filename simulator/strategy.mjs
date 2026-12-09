import { attaches, cards, choices, countMeldedCards, mark, pairs } from './rules.mjs';
import { posterior } from './opponent.mjs';
import { rng, uniformInteger } from './random.mjs';

const defaults = { memory: 'none', capacity: Infinity, signals: false, odds: false, inference: 'off' };

export const strategies = new Map();
function register(id, options) {
  strategies.set(id, Object.freeze({ ...defaults, ...options, id }));
}
register('L0', {});
register('L1', { memory: 'own' });
register('L2', { memory: 'own', signals: true });
register('L3', { memory: 'recent', signals: true, odds: true });
register('L4', { ...strategies.get('L3'), inference: 'always' });
register('L4-selectivo', { ...strategies.get('L3'), inference: 'selective' });
register('sin-descartes', { ...strategies.get('L3'), memory: 'none' });
register('sin-observacion', { ...strategies.get('L3'), signals: false });
register('sin-probabilidades', { ...strategies.get('L3'), odds: false });
register('solo-descartes', { memory: 'recent' });

export const capacities = [3, 5, 10, 15, Infinity];
export const policies = ['recent', 'own', 'rival', 'group'];
export const memoryId = (policy, capacity) => `mem-${policy}-${Number.isFinite(capacity) ? capacity : 'all'}`;
for (const policy of policies) {
  for (const capacity of capacities) {
    register(memoryId(policy, capacity), { ...strategies.get('L3'), memory: policy, capacity });
  }
}
register('error-olvido', { ...strategies.get('L3'), forget: 0.15 });
register('error-falso', { ...strategies.get('L3'), falseRecall: 0.10 });
register('error-ambos', { ...strategies.get('L3'), forget: 0.15, falseRecall: 0.10 });

function publicCards(obs) {
  return [...obs.ownMelds, ...obs.rivalMelds].flatMap(meld => meld.cards.map(card => card.index));
}

function relevant(id, obs) {
  const held = mark(obs.hand);
  return pairs[id].some(([a, b]) => held[a] && held[b]) || attaches(id, obs.ownMelds);
}

function rivalRelevance(id, obs, events) {
  const key = cards[id];
  return Number(attaches(id, obs.rivalMelds)) * 2 + events.reduce((score, item) => {
    const signal = cards[item.card];
    return score + Number(key.value === signal.value ||
      (key.suit === signal.suit && Math.abs(key.seq - signal.seq) <= 2));
  }, 0);
}

function evidenceCards(events, obs, lastChange) {
  return events.filter((event, i) => (i >= lastChange &&
    ['pass', 'reject', 'discard'].includes(event.kind) && event.card !== obs.center))
    .slice(-6).map(event => event.card);
}

function atLeastOne(size, count, draws) {
  if (count <= 0 || draws <= 0) return 0;
  let miss = 1;
  for (let i = 0; i < draws; i++) {
    if (size - i <= count) return 1;
    miss *= (size - i - count) / (size - i);
  }
  return 1 - miss;
}

function forward(hand, exposed, dead, odds, obs, known, unavailable, track) {
  const held = mark(hand);
  const outs = new Uint8Array(40);
  let unknown = 0;
  for (let target = 0; target < 40; target++) {
    if (held[target] || exposed[target] || obs.center === target || target === unavailable) continue;
    if (dead[target] || known[target]) {
      if (track && (odds || pairs[target].some(([a, b]) => held[a] && held[b]))) track.used = true;
      continue;
    }
    unknown++;
    let participants = 0;
    for (const [a, b] of pairs[target]) {
      if (held[a] && held[b]) {
        outs[a]++;
        outs[b]++;
        participants++;
      }
    }
    // A card belonging to two pairs still gets only one out for this target.
    if (participants > 1) {
      const seen = new Uint8Array(40);
      for (const [a, b] of pairs[target]) {
        if (!held[a] || !held[b]) continue;
        if (seen[a]++) outs[a]--;
        if (seen[b]++) outs[b]--;
      }
    }
  }
  const draws = Math.min(unknown, obs.stockSize, 4);
  let value = 0;
  for (const id of hand) {
    let partners = 0;
    for (const other of hand) {
      if (id === other) continue;
      if (cards[id].value === cards[other].value ||
          cards[id].suit === cards[other].suit && Math.abs(cards[id].seq - cards[other].seq) <= 2) partners++;
    }
    const chance = odds ? atLeastOne(unknown, outs[id], draws) : atLeastOne(32, outs[id], 4);
    value += chance * 1.85 + Math.min(2, partners) * 0.045 - cards[id].seq * 0.001;
  }
  return value;
}

function basicDanger(id, obs, possible, known, rejected, odds) {
  if (attaches(id, obs.rivalMelds)) return { use: 1, win: obs.rivalMelds.reduce((n, m) => n + m.cards.length, 0) >= 8 ? 1 : 0 };
  const n = possible.reduce((sum, value) => sum + value, 0) - known.reduce((sum, value) => sum + value, 0);
  const k = Math.max(0, obs.rivalSize - known.reduce((sum, value) => sum + value, 0));
  let miss = 1;
  for (const [a, b] of pairs[id]) {
    if (!possible[a] || !possible[b]) continue;
    const missing = 2 - known[a] - known[b];
    const pair = missing === 0 ? 1 : missing === 1 ? k / Math.max(1, n) :
      k * Math.max(0, k - 1) / Math.max(1, n * (n - 1));
    const discount = rejected.some(rejectedId => pairs[rejectedId]
      .some(([x, y]) => x === a && y === b || x === b && y === a)) ? 0.72 : 1;
    miss *= 1 - pair * discount;
  }
  const use = Math.min(1, 1 - miss);
  return { use: odds ? use : use * 0.8, win: countMeldedCards(obs.rivalMelds) >= 6 ? use : 0 };
}

export function createStrategy(config, seed, randomFactory = rng) {
  const policy = createEvaluator(config, seed, randomFactory);
  return { remembers: policy.remembers, observe: policy.observe,
    decide: (obs, phase, actions) => policy.decide(obs, phase, actions),
    measure: (obs, phase, actions) => policy.measure(obs, phase, actions) };
}

// The privileged evaluator is used only by the laboratory's branded adapter.
export function createEvaluator(config, seed, randomFactory = rng) {
  const memoryRandom = randomFactory(seed ^ 0xc4b72319);
  const dead = new Map();
  const rivalEvents = [];
  const confirmed = new Set();
  const sightings = config.odds ? [] : null;
  let lastChange = 0;

  function remember(event, obs) {
    if (config.memory === 'none' || event.kind !== 'reject') return;
    const id = event.card;
    if (config.memory === 'own' && !relevant(id, obs)) return;
    if (config.memory === 'rival' && rivalRelevance(id, obs, rivalEvents) === 0) return;
    if (memoryRandom() < (config.forget ?? 0)) return;
    const falseRecall = memoryRandom() < (config.falseRecall ?? 0);
    const eligible = falseRecall ? cards.filter(card => card.index !== id &&
      !obs.hand.includes(card.index) && !publicCards(obs).includes(card.index)) : [];
    const recalled = eligible.length ? eligible[uniformInteger(memoryRandom, eligible.length)].index : id;
    dead.delete(recalled);
    dead.set(recalled, event.turn);
    if (dead.size <= config.capacity) return;
    const groups = [...dead.keys()];
    function priority(candidate) {
      if (config.memory === 'own') return Number(relevant(candidate, obs));
      if (config.memory === 'rival') return rivalRelevance(candidate, obs, rivalEvents);
      if (config.memory === 'group') {
        const key = cards[candidate];
        return Math.max(groups.filter(other => cards[other].value === key.value).length,
          groups.filter(other => cards[other].suit === key.suit).length);
      }
      return 0;
    }
    let evict = groups[0];
    let lowest = priority(evict);
    for (const candidate of groups.slice(1)) {
      const score = priority(candidate);
      if (score < lowest) {
        evict = candidate;
        lowest = score;
      }
    }
    dead.delete(evict);
  }

  function observe(event, obs) {
    // A fresh sighting corrects mistaken recall. A passed public card is
    // still in play, and becomes dead only after the final rejection.
    sightings?.push(event);
    dead.delete(event.card);
    if (config.signals) {
      if (event.kind === 'exchange') confirmed.add(event.card);
      if (!event.own && ['take', 'reject', 'discard', 'pass'].includes(event.kind)) {
        if (event.kind === 'take' || event.kind === 'discard') {
          for (const id of confirmed) {
            if (id === event.card || publicCards(obs).includes(id)) confirmed.delete(id);
          }
          lastChange = rivalEvents.length;
        }
        rivalEvents.push(event);
      }
    }
    if (config.memory === 'own') {
      for (const id of dead.keys()) if (!relevant(id, obs)) dead.delete(id);
    }
    if (config.memory === 'rival') {
      for (const id of dead.keys()) if (!rivalRelevance(id, obs, rivalEvents)) dead.delete(id);
    }
    remember(event, obs);
  }

  function evaluate(obs, phase, actions, history, exactHand, track) {
    if (actions.length === 1) return { action: actions[0], scores: track ? [0] : undefined };
    const discardedHistory = history ? [...dead.keys()] : [];
    const rejected = history ? evidenceCards(rivalEvents, obs, lastChange) : [];
    const confirmedHistory = history ? [...confirmed] : [];
    const counts = { memory: discardedHistory.length, evidence: rejected.length + confirmedHistory.length,
      observed: history ? sightings?.length ?? 0 : 0 };
    const exposed = mark(publicCards(obs));
    const own = mark(obs.hand);
    const missing = mark(discardedHistory);
    const known = mark(exactHand ?? confirmedHistory);
    const rivalScore = countMeldedCards(obs.rivalMelds);
    const ownScore = countMeldedCards(obs.ownMelds);
    const terminal = !config.archivedEvaluator && obs.stockSize === 0;
    if (phase === 'hang') {
      if (terminal) return { action: actions[1], ...counts, scores: track ? [0, 1] : undefined };
      const force = rivalScore < 8 && !attaches(obs.center, obs.ownMelds) && ownScore < 7;
      return { action: actions[force ? 0 : 1], ...counts, scores: track ? [Number(force), Number(!force)] : undefined };
    }
    const discarded = phase === 'discard' || phase === 'exchange';
    const continuation = (hand, visible, unavailable) => terminal ? 0 :
      forward(hand, visible, missing, config.odds, obs, known, unavailable, track);
    const before = discarded ? 0 : continuation(obs.hand, exposed, -1);
    const guaranteedDraw = terminal && phase === 'center';
    const takeWins = action => ownScore + action.gain >= 9;
    const attach = actions.find(action => action.kind === 'attach');
    const projections = actions.map(action => {
      if (discarded) return [{ value: continuation(obs.hand.filter(id => id !== action.card), exposed, action.card),
        offer: phase === 'discard' ? action.card : null }];
      if (guaranteedDraw) {
        if (action.kind !== 'pass') return [{ value: takeWins(action) ? 1 : 0.5, offer: null }];
        if (obs.source !== 'draw') return [{ value: attach && takeWins(attach) ? 1 : 0.5, offer: null }];
        return [{ value: 0.5, offer: obs.center }];
      }
      if (action.kind === 'pass') return [{ value: before, offer: obs.source === 'draw' ? obs.center : null }];
      if (ownScore + action.gain >= 9) return [{ value: 100, offer: null }];
      const hand = action.kind === 'meld' ? obs.hand.filter(id => !action.group.needs.includes(id)) : obs.hand;
      const value = action.gain * 1.8;
      if (!hand.length || !obs.stockSize) return [{ value, offer: null }];
      const afterMeld = exposed.slice();
      if (action.kind === 'meld') for (const card of action.group.cards) afterMeld[card.index] = 1;
      return hand.map(id => ({ offer: id,
        value: value + continuation(hand.filter(card => card !== id), afterMeld, id) }));
    });
    const best = values => values.reduce((max, value, i) => {
      const saferTie = guaranteedDraw && actions[max].kind === 'pass' && actions[i].kind !== 'pass';
      return value > values[max] || value === values[max] && saferTie ? i : max;
    }, 0);
    const riskTargets = [...new Set(projections.flatMap(group => group
      .map(projection => projection.offer).filter(id => id !== null)))];
    const risk = danger => danger
      ? guaranteedDraw ? 0.5 * danger.win : 1.7 * danger.use + 4.2 * danger.win
      : 0;
    const scores = dangers => projections.map(group => Math.max(...group
      .map(({ value, offer }) => value - risk(dangers.get(offer)))));
    const baseline = actions[best(scores(new Map()))];
    if (!riskTargets.length) return { action: baseline, baseline, ...counts,
      scores: track ? scores(new Map()) : undefined };

    const candidates = cards.filter(card => !own[card.index] && !exposed[card.index] &&
      obs.center !== card.index && (!missing[card.index] || known[card.index])).map(card => card.index);
    // The just-flipped card is the offer, never part of the hypothetical rival hand.
    const possible = mark(candidates);
    if (track && (config.signals || config.odds) && !exactHand) {
      track.used ||= discardedHistory.some(id => !own[id] && !exposed[id] && obs.center !== id) ||
        confirmedHistory.length > 0 ||
        rejected.some(signal => riskTargets.some(id => pairs[id].some(([a, b]) =>
          possible[a] && possible[b] && pairs[signal].some(([x, y]) => x === a && y === b || x === b && y === a))));
    }
    const exactDanger = id => {
      const responses = choices(id, exactHand, obs.rivalMelds);
      return { use: Number(responses.length > 1),
        win: Number(responses.some(action => rivalScore + action.gain >= 9)) };
    };
    const basic = new Map(riskTargets.map(id => [id, exactHand ? exactDanger(id) : config.signals || config.odds
      ? basicDanger(id, obs, possible, known, rejected, config.odds)
      : { use: Number(attaches(id, obs.rivalMelds)), win: Number(rivalScore >= 8 && attaches(id, obs.rivalMelds)) }]));
    const basicScores = scores(basic);
    const ranked = [...basicScores].sort((a, b) => b - a);
    const difficult = ranked[0] - ranked[1] <= 0.55 || (rivalScore >= 6 && ranked[0] < 100);
    let advanced = {};
    if (!exactHand && (config.inference === 'always' || config.inference === 'selective' && difficult)) {
      // The selective gate must not change the samples on states evaluated by both strategies.
      const decisionSeed = seed ^ Math.imul(obs.turn + 1, 0x45d9f3b) ^
        Math.imul((obs.center ?? 40) + 1, 0x27d4eb2d);
      advanced = posterior(obs, candidates, confirmedHistory, rejected, riskTargets, randomFactory(decisionSeed));
      if (track && advanced.mode && rejected.length) track.used = true;
    }
    const dangers = new Map([...basic, ...(advanced.probabilities ?? [])]);
    const values = scores(dangers);
    const chosen = best(values);
    const projection = projections[chosen].reduce((previous, current) =>
      current.value - risk(dangers.get(current.offer)) > previous.value - risk(dangers.get(previous.offer))
        ? current : previous);
    return {
      action: actions[chosen], baseline, ...counts, mode: advanced.mode, hypotheses: advanced.hypotheses,
      scores: track ? values : undefined, estimates: dangers.get(projection.offer), changed: chosen !== best(basicScores), difficult, withoutInference: actions[best(basicScores)]
    };
  }

  function measure(obs, phase, actions, exactHand) {
    const track = { used: false };
    const observed = evaluate(obs, phase, actions, true, exactHand, track);
    const control = track.used ? evaluate(obs, phase, actions, false, exactHand, {}) : observed;
    return {
      index: actions.indexOf(observed.action), withoutHistory: actions.indexOf(control.action),
      consulted: track.used,
      scoreChanged: observed.scores.some((score, index) => Math.abs(score - control.scores[index]) > 1e-9)
    };
  }

  function belief() {
    return { dead: [...dead.keys()], confirmed: [...confirmed] };
  }

  return { belief, remembers: config.memory !== 'none' || config.signals, observe, measure,
    decide: (obs, phase, actions, exactHand) => evaluate(obs, phase, actions, true, exactHand, null) };
}
