import { createEvaluator, strategies } from './strategy.mjs';

const privileged = new WeakMap();

export function createOracle(seed, randomFactory, buildPolicy = policy => policy) {
  const policy = buildPolicy(createEvaluator({ ...strategies.get('L4'), inference: 'off' }, seed, randomFactory));
  const player = Object.freeze({ remembers: true, observe: policy.observe });
  privileged.set(player, policy);
  return player;
}

export function isOracle(player) {
  return privileged.has(player);
}

export function oracleDecision(player, obs, phase, actions, rivalHand) {
  const policy = privileged.get(player);
  if (!policy) throw new Error('El acceso a la mano rival está reservado al Oracle del laboratorio');
  return policy.decide(obs, phase, actions, [...rivalHand]);
}
