import { createHash } from 'node:crypto';
import { decisionKey } from './engine.mjs';
import { createStrategy, strategies } from './strategy.mjs';

export const observedLevels = ['L0', 'L1', 'L2', 'L3', 'L4'];

export function newTelemetry() {
  return Object.fromEntries(observedLevels.map(id => [id, {
    alternatives: 0, relevantHistory: 0, consultedHistory: 0, scoreChanged: 0, actionChanged: 0,
    versusPrevious: 0, versusL0: 0
  }]));
}

function priority(key) {
  return createHash('sha256').update(key).digest().readUInt32LE();
}

// All policies receive one seat's ordinary observations, in the order emitted
// by the main game. Their proposed actions never drive that game.
export function counterfactual({ seeds, occupied, randomFactory, totals, identity, sampleForks }) {
  const policies = seeds.map(seed => observedLevels.map(id => createStrategy(strategies.get(id), seed, randomFactory)));
  const candidates = new Map();

  function observe(seat, event, obs) {
    for (const policy of policies[seat]) {
      if (policy.remembers) policy.observe(event, obs);
    }
  }

  function decide(point) {
    const { seat, phase, obs, actions, ordinal, original } = point;
    const evaluations = policies[seat].map(policy => policy.measure(obs, phase, actions));
    // L4 establishes whether this state provides an opportunity to use legal
    // history, regardless of how much the profile being scored remembers.
    const relevant = evaluations.at(-1).consulted;
    observedLevels.forEach((id, i) => {
      const evaluation = evaluations[i];
      const stats = totals[id];
      stats.alternatives++;
      stats.relevantHistory += Number(relevant);
      stats.consultedHistory += Number(evaluation.consulted);
      stats.scoreChanged += Number(evaluation.scoreChanged);
      stats.actionChanged += Number(evaluation.index !== evaluation.withoutHistory);
      const previous = evaluations[i - 1];
      stats.versusPrevious += Number(i > 0 && evaluation.index !== previous.index);
      stats.versusL0 += Number(evaluation.index !== evaluations[0].index);
      if (!sampleForks || id !== occupied[seat] || phase === 'exchange') return;
      if (evaluation.index !== original) throw new Error('La estrategia sombra no reproduce al jugador del mismo nivel');
      for (const [kind, replacement] of [
        [`historia/${id}`, evaluation.withoutHistory], [`nivel/${id}`, previous?.index]
      ]) {
        if (replacement === undefined || replacement === original) continue;
        const rank = priority(`punto/${identity}/${kind}/${ordinal}/${seat}`);
        if (rank >= (candidates.get(kind)?.rank ?? Infinity)) continue;
        candidates.set(kind, { rank, ordinal, seat, original, replacement, kind, phase,
          signature: decisionKey(obs, phase, actions) });
      }
    });
  }

  return { observe, decide, candidates };
}

export function sampleAcrossGames(target, candidates, context, cap) {
  for (const [kind, point] of candidates) {
    const sample = target.get(kind) ?? { eligible: 0, cases: [] };
    sample.eligible++;
    const rank = priority(`partida/${context.identity}/${kind}`);
    if (sample.cases.length < cap || rank < sample.cases.at(-1).rank) {
      sample.cases.push({ point, context, rank });
      sample.cases.sort((a, b) => a.rank - b.rank);
      if (sample.cases.length > cap) sample.cases.pop();
    }
    target.set(kind, sample);
  }
}
