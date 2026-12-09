import { uniformInteger } from './random.mjs';
import { attaches, mark, pairs, patterns } from './rules.mjs';

const EXACT_LIMIT = 96;
const SAMPLES = 64;

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) result = result * (n - i + 1) / i;
  return Math.round(result);
}

export function posterior(obs, candidates, confirmed, rejected, targets, random) {
  const certain = [...new Set(confirmed.filter(id => candidates.includes(id)))];
  const known = mark(certain);
  const pool = candidates.filter(id => !known[id]);
  const need = obs.rivalSize - certain.length;
  const probabilities = new Map();
  const uncertain = [];
  for (const id of targets) {
    const attach = attaches(id, obs.rivalMelds);
    if (attach) probabilities.set(id, { use: 1, win: 0 });
    uncertain.push({ id, attach });
  }

  const totalHands = choose(pool.length, need);
  if (!totalHands) return { probabilities, hypotheses: 0 };
  const score = obs.rivalMelds.reduce((sum, meld) => sum + meld.cards.length, 0);
  const test = uncertain.map(({ id, attach }) => {
    // Longer runs and quartets can win with fewer than six cards already down.
    const winningGain = 9 - score;
    return {
      id, attach, usePairs: pairs[id],
      winGroups: winningGain <= 1 ? pairs[id] : winningPatterns(id, winningGain, obs.rivalSize)
    };
  });
  const outcomes = test.map(() => ({ use: 0, win: 0 }));
  const evidence = rejected.map(id => pairs[id]);
  const exact = totalHands <= EXACT_LIMIT;
  let normalizer = 0;
  let hypotheses = 0;

  function evaluate() {
    let weight = 1;
    for (const group of evidence) {
      if (group.some(([a, b]) => known[a] && known[b])) weight *= 0.72;
    }
    normalizer += weight;
    hypotheses++;
    test.forEach(({ attach, usePairs, winGroups }, i) => {
      if (attach || usePairs.some(([a, b]) => known[a] && known[b])) outcomes[i].use += weight;
      if ((attach && score >= 8) || winGroups.some(group => group.every(id => known[id]))) {
        outcomes[i].win += weight;
      }
    });
  }

  function enumerate(start, remaining) {
    if (!remaining) {
      evaluate();
      return;
    }
    for (let i = start; i <= pool.length - remaining; i++) {
      known[pool[i]] = 1;
      enumerate(i + 1, remaining - 1);
      known[pool[i]] = 0;
    }
  }

  if (exact) enumerate(0, need);
  else {
    // Partial Fisher–Yates samples the uniform proposal over compatible hands.
    // Rejection evidence enters as a likelihood weight in both paths.
    for (let sample = 0; sample < SAMPLES; sample++) {
      for (let i = 0; i < need; i++) {
        const j = i + uniformInteger(random, pool.length - i);
        [pool[i], pool[j]] = [pool[j], pool[i]];
        known[pool[i]] = 1;
      }
      evaluate();
      for (let i = 0; i < need; i++) known[pool[i]] = 0;
    }
  }
  test.forEach(({ id }, i) => {
    probabilities.set(id, { use: outcomes[i].use / normalizer, win: outcomes[i].win / normalizer });
  });
  return { probabilities, mode: exact ? 'exact' : 'sampled', hypotheses };
}


function winningPatterns(id, gain, size) {
  return patterns[id].filter(group => group.cards.length >= gain && group.needs.length <= size)
    .map(group => group.needs);
}
