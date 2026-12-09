import browserRules from '../game.js';

export const { countMeldedCards, isValidMeld, canAttachToMeld, mergeAdjacentRuns } = browserRules;
export const cards = Object.freeze(browserRules.createDeck().map((card, index) =>
  Object.freeze({ ...card, index })));
const indexById = new Map(cards.map(card => [card.id, card.index]));
export { rng } from './random.mjs';

export function deal(random) {
  if (!random.integer) return browserRules.createShuffledDeck(random).map(card => indexById.get(card.id));
  const deck = cards.map(card => card.index);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = random.integer(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Build the complete catalog using the browser validator, including all choices
// of two suits when the fourth card of a set is also held.
const catalog = [];
for (const { value } of cards.slice(0, 10)) {
  const same = cards.filter(card => card.value === value);
  catalog.push(same);
  for (const excluded of same) catalog.push(same.filter(card => card !== excluded));
}
for (let offset = 0; offset < 40; offset += 10) {
  for (let start = offset; start < offset + 8; start++) {
    for (let end = start + 3; end <= offset + 10; end++) catalog.push(cards.slice(start, end));
  }
}
export const patterns = cards.map(center => catalog
  .filter(group => group.includes(center))
  .map(group => {
    const meld = isValidMeld(group);
    if (!meld.valid) throw new Error('Combinación inválida en el catálogo');
    return Object.freeze({
      cards: Object.freeze(meld.sortedCards),
      type: meld.type,
      needs: Object.freeze(group.filter(card => card !== center).map(card => card.index))
    });
  }));
export const pairs = patterns.map(groups => groups.filter(group => group.needs.length === 2)
  .map(group => group.needs));

export function mark(ids) {
  const marked = new Uint8Array(40);
  for (const id of ids) marked[id] = 1;
  return marked;
}

export function attaches(id, melds) {
  return melds.some(meld => canAttachToMeld(cards[id], meld));
}

export function uses(id, hand, melds) {
  if (attaches(id, melds)) return true;
  const held = mark(hand);
  return pairs[id].some(([a, b]) => held[a] && held[b]);
}

export function choices(center, hand, melds) {
  const held = mark(hand);
  const result = patterns[center].filter(group => group.needs.every(id => held[id]))
    .map(group => ({ kind: 'meld', group, gain: group.cards.length }));
  melds.forEach((meld, index) => {
    const updated = canAttachToMeld(cards[center], meld);
    if (updated) result.push({ kind: 'attach', index, updated, gain: 1 });
  });
  result.push({ kind: 'pass', gain: 0 });
  return result;
}
