import { continueGame } from './engine.mjs';
import { cards, countMeldedCards, uses } from './rules.mjs';
import { generators, uniformInteger } from './random.mjs';

export function sampleWorld(obs, belief, random, exactHand) {
  const visible = new Set([...obs.hand, ...obs.ownMelds.flatMap(meld => meld.cards.map(card => card.index)),
    ...obs.rivalMelds.flatMap(meld => meld.cards.map(card => card.index))]);
  if (obs.center !== null) visible.add(obs.center);
  const dead = [...new Set(belief.dead)];
  const rival = [...new Set(exactHand ?? belief.confirmed)];
  const valid = id => Number.isInteger(id) && !!cards[id] && !visible.has(id);
  if (rival.length > obs.rivalSize || exactHand && rival.length !== obs.rivalSize ||
      dead.some(id => !valid(id) || rival.includes(id)) || rival.some(id => !valid(id))) {
    throw new Error('Historial incompatible con el estado observable');
  }
  const excluded = new Set([...visible, ...dead, ...rival]);
  const unknown = cards.filter(card => !excluded.has(card.index)).map(card => card.index);
  const missing = obs.rivalSize - rival.length;
  if (unknown.length < missing + obs.stockSize) throw new Error('No caben la mano rival y el mazo');
  for (let i = unknown.length - 1; i > 0; i--) {
    const other = uniformInteger(random, i + 1);
    [unknown[i], unknown[other]] = [unknown[other], unknown[i]];
  }
  rival.push(...unknown.slice(0, missing));
  const stock = unknown.slice(missing, missing + obs.stockSize);
  dead.push(...unknown.slice(missing + obs.stockSize));
  return { rival, stock, dead };
}

// A fixed, inexpensive policy for both seats in every hypothetical continuation.
// It sees no more than its own hypothetical hand and public state.
export const continuationPolicy = Object.freeze({
  decide(obs, phase, actions) {
    if (actions.length === 1) return { action: actions[0] };
    if (phase === 'center') {
      return { action: actions.reduce((best, action) => action.gain > best.gain ? action : best) };
    }
    if (phase === 'hang') {
      const force = obs.stockSize > 0 && countMeldedCards(obs.rivalMelds) < 8 &&
        !uses(obs.center, obs.hand, obs.ownMelds);
      return { action: actions[force ? 0 : 1] };
    }
    let minimum = Infinity;
    let worst = actions[0];
    const hand = obs.hand.map(id => cards[id]);
    for (const action of actions) {
      const card = cards[action.card];
      let value = -card.seq * 0.03;
      for (const other of hand) {
        if (card === other) continue;
        if (card.value === other.value) value += 3.2;
        if (card.suit === other.suit) {
          const gap = Math.abs(card.seq - other.seq);
          if (gap === 1) value += 2.6;
          if (gap === 2) value += 1;
        }
      }
      if (value < minimum) {
        worst = action;
        minimum = value;
      }
    }
    return { action: worst };
  }
});

const simulatedPlayers = [continuationPolicy, continuationPolicy];

export function decisionSeed(seed, obs, phase) {
  const phaseIndex = { center: 1, discard: 2, hang: 3 }[phase];
  return seed ^ Math.imul(obs.turn + 1, 0x45d9f3b) ^ Math.imul((obs.center ?? 40) + 1, 0x27d4eb2d) ^
    Math.imul(phaseIndex, 0x7f4a7c15);
}

export function rolloutValues({ obs, phase, actions, belief, exactHand, samples, seed, verify = false }) {
  const random = generators.xoshiro128ss(decisionSeed(seed, obs, phase));
  const totals = actions.map(() => 0);
  for (let sample = 0; sample < samples; sample++) {
    const world = sampleWorld(obs, belief, random, exactHand);
    actions.forEach((_, action) => {
      const { winner } = continueGame({ obs, world, phase, action, players: simulatedPlayers, verify });
      totals[action] += winner === null ? 0.5 : Number(winner === 0);
    });
  }
  return totals.map(sum => sum / samples);
}

export function chooseRollout(values, fallback) {
  let best = fallback;
  for (let index = 0; index < values.length; index++) {
    if (values[index] > values[best]) best = index;
  }
  return best;
}

export function planner(base, seed, samples) {
  return {
    remembers: base.remembers, observe: base.observe,
    decide(obs, phase, actions, exactHand) {
      const heuristic = base.decide(obs, phase, actions, exactHand);
      if (actions.length < 2 || phase === 'exchange') return heuristic;
      // Immediate wins need no estimation, and are shared by both evaluators.
      const score = countMeldedCards(obs.ownMelds);
      if (phase === 'center' && actions.some(action => score + action.gain >= 9)) return heuristic;
      const values = rolloutValues({ obs, phase, actions, belief: base.belief(), exactHand, samples, seed });
      const index = chooseRollout(values, actions.indexOf(heuristic.action));
      return { ...heuristic, action: actions[index], rollouts: samples * actions.length, values };
    }
  };
}
