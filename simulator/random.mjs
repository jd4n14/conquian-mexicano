import { createHash } from 'node:crypto';

const RANGE = 0x100000000;

export function rng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / RANGE;
  };
}

export function xoshiroWords(words) {
  let [a, b, c, d] = words;
  if (!(a | b | c | d)) throw new Error('Estado xoshiro128** vacío');
  const rotate = (word, size) => (word << size) | (word >>> (32 - size));

  function next() {
    const value = Math.imul(rotate(Math.imul(b, 5), 7), 9) >>> 0;
    const shifted = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= shifted;
    d = rotate(d, 11);
    return value;
  }

  const random = () => next() / RANGE;
  random.integer = bound => {
    if (!Number.isInteger(bound) || bound <= 0 || bound > RANGE) throw new Error('Rango aleatorio inválido');
    const limit = RANGE - RANGE % bound;
    let value;
    do value = next(); while (value >= limit);
    return value % bound;
  };
  return random;
}

function xoshiro(seed) {
  const digest = createHash('sha256').update(`conquian/xoshiro128**/${seed >>> 0}`).digest();
  const words = [0, 4, 8, 12].map(offset => digest.readUInt32LE(offset));
  if (words.every(word => word === 0)) words[0] = 1;
  return xoshiroWords(words);
}

export const generators = Object.freeze({ mulberry32: rng, xoshiro128ss: xoshiro });
export const uniformInteger = (random, bound) => random.integer
  ? random.integer(bound) : Math.floor(random() * bound);
