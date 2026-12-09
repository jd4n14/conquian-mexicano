/**
 * ============================================================================
 * CAPA 1: ConquianEngine (Funciones puras de reglas mexicanas de Wikipedia)
 * ============================================================================
 */
const ConquianEngine = (() => {
  const SUITS = [
    { id: 'oros', name: 'Oros', color: '#d97706' },
    { id: 'copas', name: 'Copas', color: '#dc2626' },
    { id: 'espadas', name: 'Espadas', color: '#1d4ed8' },
    { id: 'bastos', name: 'Bastos', color: '#15803d' }
  ];

  // Orden lógico de escalera: 1..7 conectando directo con 10, 11, 12
  const RANKS = [
    { value: 1, label: '1', name: 'As', seq: 0 },
    { value: 2, label: '2', name: 'Dos', seq: 1 },
    { value: 3, label: '3', name: 'Tres', seq: 2 },
    { value: 4, label: '4', name: 'Cuatro', seq: 3 },
    { value: 5, label: '5', name: 'Cinco', seq: 4 },
    { value: 6, label: '6', name: 'Seis', seq: 5 },
    { value: 7, label: '7', name: 'Siete', seq: 6 },
    { value: 10, label: '10', name: 'Sota', seq: 7 },
    { value: 11, label: '11', name: 'Caballo', seq: 8 },
    { value: 12, label: '12', name: 'Rey', seq: 9 }
  ];

  function createDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({
          id: `${rank.value}_${suit.id}`,
          suit: suit.id,
          suitName: suit.name,
          color: suit.color,
          value: rank.value,
          label: rank.label,
          name: rank.name,
          seq: rank.seq
        });
      }
    }
    return deck;
  }

  function createShuffledDeck(random = Math.random) {
    const deck = createDeck();
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  function countMeldedCards(melds) {
    return melds.reduce((sum, m) => sum + m.cards.length, 0);
  }

  // Valida tercias/cuartetos (3-4 del mismo valor y distinto palo) o corridas (3+ consecutivas del mismo palo)
  function isValidMeld(cards) {
    if (!cards || cards.length < 3) {
      return { valid: false, type: null, sortedCards: [] };
    }

    // Tercia / Cuarteto
    if (cards.length <= 4) {
      const val = cards[0].value;
      const sameValue = cards.every(c => c.value === val);
      const uniqueSuits = new Set(cards.map(c => c.suit));
      if (sameValue && uniqueSuits.size === cards.length) {
        return {
          valid: true,
          type: 'set',
          sortedCards: [...cards].sort((a, b) => a.suit.localeCompare(b.suit))
        };
      }
    }

    // Corrida
    const suit = cards[0].suit;
    if (cards.every(c => c.suit === suit)) {
      const sorted = [...cards].sort((a, b) => a.seq - b.seq);
      let consecutive = true;
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].seq !== sorted[i - 1].seq + 1) {
          consecutive = false;
          break;
        }
      }
      if (consecutive) {
        return {
          valid: true,
          type: 'run',
          sortedCards: sorted
        };
      }
    }

    return { valid: false, type: null, sortedCards: [] };
  }

  function mergeAdjacentRuns(melds) {
    for (let index = 0; index < melds.length; index++) {
      const run = melds[index];
      if (run.type !== 'run') continue;

      for (let next = index + 1; next < melds.length; next++) {
        const other = melds[next];
        if (other.type !== 'run') continue;

        const combined = isValidMeld([...run.cards, ...other.cards]);
        if (!combined.valid) continue;

        run.cards = combined.sortedCards;
        melds.splice(next, 1);
        // La corrida ampliada puede conectar con otra que ya se revisó.
        next = index;
      }
    }
  }

  // Valida si una carta encaja en una liga ya bajada (cuarteto o extremo de corrida)
  function canAttachToMeld(card, meld) {
    if (!card || !meld) return null;
    const result = isValidMeld([...meld.cards, card]);
    return result.valid ? result.sortedCards : null;
  }

  function findAttachableOwnMeld(card, ownMelds) {
    if (!card || !ownMelds) return null;
    for (const meld of ownMelds) {
      const updatedCards = canAttachToMeld(card, meld);
      if (updatedCards) {
        return { meld, updatedCards };
      }
    }
    return null;
  }

  // Encuentra todas las combinaciones válidas de 2+ cartas de la mano que ligan con centerCard
  function findAllValidMeldsWithCenter(centerCard, hand) {
    if (!centerCard || !hand || hand.length < 2) return [];
    const results = [];

    // 1. Tercias / Cuartetos
    const sameVal = hand.filter(c => c.value === centerCard.value && c.suit !== centerCard.suit);
    if (sameVal.length >= 2) {
      results.push([centerCard, sameVal[0], sameVal[1]]);
      if (sameVal.length >= 3) {
        results.push([centerCard, ...sameVal]);
      }
    }

    // 2. Corridas del mismo palo
    const sameSuit = [...hand.filter(c => c.suit === centerCard.suit), centerCard].sort((a, b) => a.seq - b.seq);
    for (let i = 0; i < sameSuit.length; i++) {
      const run = [sameSuit[i]];
      for (let j = i + 1; j < sameSuit.length; j++) {
        if (sameSuit[j].seq === run[run.length - 1].seq + 1) {
          run.push(sameSuit[j]);
          if (run.length >= 3 && run.some(c => c.id === centerCard.id)) {
            results.push([...run]);
          }
        } else if (sameSuit[j].seq > run[run.length - 1].seq + 1) {
          break;
        }
      }
    }

    return results;
  }

  // Evaluador heurístico rápido: selecciona la carta más aislada de una mano
  function chooseWorstIsolatedCard(hand) {
    if (!hand || hand.length === 0) return null;
    let worst = hand[0];
    let lowestScore = Infinity;

    for (const card of hand) {
      let synergy = 0;
      for (const other of hand) {
        if (card.id === other.id) continue;
        if (card.value === other.value) synergy += 3.2;
        if (card.suit === other.suit && Math.abs(card.seq - other.seq) === 1) synergy += 2.6;
        if (card.suit === other.suit && Math.abs(card.seq - other.seq) === 2) synergy += 1.0;
      }
      const score = synergy - (card.value * 0.03);
      if (score < lowestScore) {
        lowestScore = score;
        worst = card;
      }
    }
    return worst;
  }

  function formatCard(c) {
    return c ? `${c.name} (${c.label}) de ${c.suitName}` : 'Ninguna';
  }

  return {
    createDeck,
    createShuffledDeck,
    countMeldedCards,
    isValidMeld,
    mergeAdjacentRuns,
    canAttachToMeld,
    findAttachableOwnMeld,
    findAllValidMeldsWithCenter,
    chooseWorstIsolatedCard,
    formatCard
  };
})();

// Diálogo de Don Ramiro.
const randomRamiroQuote = (() => {
  const LOCAL_QUOTES = [
    "¡Aguas con esos oros que queman!",
    "Esa carta ni con pegamento me sirve.",
    "Ahí te va esa, a ver si no te ahorcas solo.",
    "Conquián cerrado no admite reclamos, sobrino.",
    "¡Ojo al cristo que es de plata!",
    "Pago con esta y me quedo bien parado.",
    "Ya voy oliendo esas nueve cartas en la mesa."
  ];

  return () => LOCAL_QUOTES[Math.floor(Math.random() * LOCAL_QUOTES.length)];
})();

/**
 * ============================================================================
 * CAPA 2: GameStore (Máquina de estados determinista y 100% síncrona)
 * Fases: 'EXCHANGE' | 'DECIDE_CENTER' | 'PAY_DISCARD' | 'CPU_THINKING' | 'CAN_HANG_CPU' | 'GAME_OVER'
 * ============================================================================
 */
const GameStore = (() => {
  let state = null;
  let activeTimer = null;
  let swapToastTimer = null;
  const listeners = [];
  let hangDurationMs = 3500;

  function subscribe(fn) {
    listeners.push(fn);
  }

  function notify() {
    for (const fn of listeners) fn(state);
  }

  function clearTimers() {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (swapToastTimer) {
      clearTimeout(swapToastTimer);
      swapToastTimer = null;
    }
  }

  function initGame() {
    clearTimers();
    const deck = ConquianEngine.createShuffledDeck();
    const playerHand = deck.splice(0, 8);
    const cpuHand = deck.splice(0, 8);

    sortCards(playerHand, 'rank');

    state = {
      deck,
      centerCard: null,
      centerOrigin: null,     // 'deck' | 'discard' | 'passed'
      playerHand,
      cpuHand,
      playerMelds: [],
      cpuMelds: [],
      selectedIds: new Set(),
      phase: 'EXCHANGE',
      statusText: 'Para cambiar una carta, selecciónala y toca la mano de Don Ramiro.',
      banterText: '¿Hacemos cambio de 1 carta para calentar el tapete?',
      swapInfo: null,
      gameResult: null,
      lastMeldCardId: null,
      cpuCenterCardId: null,
      hangDeadline: null
    };

    notify();
  }

  function sortCards(cards, mode) {
    if (mode === 'rank') {
      cards.sort((a, b) => a.seq - b.seq || a.suit.localeCompare(b.suit));
    } else {
      cards.sort((a, b) => a.suit.localeCompare(b.suit) || a.seq - b.seq);
    }
  }

  function sortPlayerHand(mode) {
    if (!state || state.phase === 'GAME_OVER') return;
    sortCards(state.playerHand, mode);
    notify();
  }

  function toggleSelectCard(cardId) {
    if (!state || state.phase === 'CPU_THINKING' || state.phase === 'CAN_HANG_CPU' || state.phase === 'GAME_OVER') return;

    if (state.phase === 'EXCHANGE' || state.phase === 'PAY_DISCARD') {
      if (state.selectedIds.has(cardId)) {
        state.selectedIds.clear();
      } else {
        state.selectedIds.clear();
        state.selectedIds.add(cardId);
      }
    } else if (state.phase === 'DECIDE_CENTER') {
      if (state.selectedIds.has(cardId)) {
        state.selectedIds.delete(cardId);
      } else {
        state.selectedIds.add(cardId);
      }
    }
    notify();
  }

  // FASE: EXCHANGE -> Intercambio síncrono instantáneo y transición a TURN_START ('DECIDE_CENTER')
  function executeExchange(skip = false) {
    if (!state || state.phase !== 'EXCHANGE') return;

    if (!skip) {
      if (state.selectedIds.size !== 1) return;
      const [playerCardId] = Array.from(state.selectedIds);
      const pIdx = state.playerHand.findIndex(c => c.id === playerCardId);
      if (pIdx === -1) return;

      const cpuChoice = ConquianEngine.chooseWorstIsolatedCard(state.cpuHand);
      const cIdx = state.cpuHand.findIndex(c => c.id === cpuChoice.id);

      const [givenByPlayer] = state.playerHand.splice(pIdx, 1);
      const [givenByCpu] = state.cpuHand.splice(cIdx, 1);

      state.playerHand.push(givenByCpu);
      state.cpuHand.push(givenByPlayer);
      sortCards(state.playerHand, 'rank');

      state.swapInfo = {
        gave: `${givenByPlayer.label} de ${givenByPlayer.suitName}`,
        got: `${givenByCpu.label} de ${givenByCpu.suitName}`
      };

      swapToastTimer = setTimeout(() => {
        if (state) {
          state.swapInfo = null;
          notify();
        }
      }, 2600);

      state.banterText = randomRamiroQuote();
    } else {
      state.banterText = '¡Órale pues, directo al tapete sin cambio!';
    }

    state.selectedIds.clear();
    state.phase = 'DECIDE_CENTER';
    state.statusText = 'Toma la primera carta del mazo para empezar.';
    notify();
  }

  function playerDrawFromDeck() {
    if (!state || state.phase !== 'DECIDE_CENTER' || state.centerCard) return;
    if (state.deck.length === 0) {
      finishGame('DRAW');
      return;
    }

    const card = state.deck.pop();
    state.centerCard = card;
    state.centerOrigin = 'deck';
    state.cpuCenterCardId = null;
    state.selectedIds.clear();
    state.statusText = `Tomaste ${ConquianEngine.formatCard(card)}. Bájala, pégala o pásala.`;
    notify();
  }

  // FASE: DECIDE_CENTER -> Bajar nueva liga con la carta del centro + 2 o más de la mano
  function playerMeldCenter() {
    if (!state || state.phase !== 'DECIDE_CENTER' || !state.centerCard) return;

    const chosen = state.playerHand.filter(c => state.selectedIds.has(c.id));
    if (chosen.length < 2) {
      state.statusText = 'Selecciona 2 o más cartas de tu mano para combinar con la Carta en Mesa.';
      notify();
      return;
    }

    const check = ConquianEngine.isValidMeld([state.centerCard, ...chosen]);
    if (!check.valid) {
      state.statusText = `Esas cartas no forman tercia ni corrida válida con ${ConquianEngine.formatCard(state.centerCard)}.`;
      notify();
      return;
    }

    state.playerHand = state.playerHand.filter(c => !state.selectedIds.has(c.id));
    state.playerMelds.push({
      id: `pm_${Date.now()}`,
      type: check.type,
      cards: check.sortedCards
    });

    const used = state.centerCard;
    state.lastMeldCardId = used.id;
    state.centerCard = null;
    state.centerOrigin = null;
    state.selectedIds.clear();

    if (checkVictoryOrDraw()) return;

    if (state.playerHand.length > 0) {
      state.phase = 'PAY_DISCARD';
      state.statusText = `¡Bajaste liga con ${used.label} de ${used.suitName}! Selecciona una carta y toca la bandeja.`;
      notify();
    } else {
      state.statusText = 'Bajaste liga y tienes 0 en mano; esperas tu 9ª carta del centro.';
      startCpuTurn();
    }
  }

  // FASE: DECIDE_CENTER -> Pegar la carta del centro a una liga propia
  function playerAttachCenterToOwnMeld(meldId = null) {
    if (!state || state.phase !== 'DECIDE_CENTER' || !state.centerCard) return;

    let target = null;
    if (meldId) {
      const meld = state.playerMelds.find(m => m.id === meldId);
      const updated = ConquianEngine.canAttachToMeld(state.centerCard, meld);
      if (meld && updated) target = { meld, updatedCards: updated };
    } else {
      target = ConquianEngine.findAttachableOwnMeld(state.centerCard, state.playerMelds);
    }

    if (!target) {
      state.statusText = `El ${ConquianEngine.formatCard(state.centerCard)} no encaja en tus ligas.`;
      notify();
      return;
    }

    target.meld.cards = target.updatedCards;
    const used = state.centerCard;
    state.lastMeldCardId = used.id;
    state.centerCard = null;
    state.centerOrigin = null;
    state.selectedIds.clear();

    if (checkVictoryOrDraw()) return;

    if (state.playerHand.length > 0) {
      state.phase = 'PAY_DISCARD';
      state.statusText = `¡Pegaste ${used.label} de ${used.suitName}! Selecciona una carta y toca la bandeja.`;
      notify();
    } else {
      state.statusText = 'Pegaste carta y tienes 0 en mano; esperas tu 9ª carta del centro.';
      startCpuTurn();
    }
  }

  // FASE: PAY_DISCARD -> Pagar 1 carta de la mano al centro
  function playerPayDiscard() {
    if (!state || state.phase !== 'PAY_DISCARD' || state.selectedIds.size !== 1) return;

    const [cardId] = Array.from(state.selectedIds);
    const idx = state.playerHand.findIndex(c => c.id === cardId);
    if (idx === -1) return;

    const [paid] = state.playerHand.splice(idx, 1);
    state.centerCard = paid;
    state.centerOrigin = 'discard';
    state.selectedIds.clear();

    if (checkVictoryOrDraw()) return;

    state.statusText = `Pagaste descarte con ${ConquianEngine.formatCard(paid)}. Turno de Don Ramiro...`;
    startCpuTurn();
  }

  // Rechazar una carta de Don Ramiro deja el mazo disponible para el jugador.
  function playerPassCenter() {
    if (!state || state.phase !== 'DECIDE_CENTER' || !state.centerCard) return;

    // Regla de Ahorcar inverso: si el jugador intenta pasar una carta que le entra en sus propias ligas, Don Ramiro lo ahorca
    const playerMustAttach = ConquianEngine.findAttachableOwnMeld(state.centerCard, state.playerMelds);
    if (playerMustAttach) {
      const forced = state.centerCard;
      state.lastMeldCardId = forced.id;
      playerMustAttach.meld.cards = playerMustAttach.updatedCards;
      state.centerCard = null;
      state.centerOrigin = null;
      state.selectedIds.clear();
      state.banterText = '¡Te ahorqué! Esa carta cabe en tu liga y la tienes que pegar.';

      if (checkVictoryOrDraw()) return;

      if (state.playerHand.length > 0) {
        state.phase = 'PAY_DISCARD';
        state.statusText = `⚡ ¡Don Ramiro te ahorcó con ${ConquianEngine.formatCard(forced)}! Selecciona una carta y toca la bandeja.`;
        notify();
      } else {
        state.statusText = `⚡ ¡Don Ramiro te ahorcó con ${ConquianEngine.formatCard(forced)}! Sin cartas en mano.`;
        startCpuTurn();
      }
      return;
    }

    const passed = state.centerCard;
    state.selectedIds.clear();
    if (passed.id === state.cpuCenterCardId) {
      state.centerCard = null;
      state.centerOrigin = null;
      state.cpuCenterCardId = null;
      if (checkVictoryOrDraw()) return;
      state.statusText = 'Rechazaste la carta de Don Ramiro. Toca el mazo para voltear la tuya.';
      notify();
      return;
    }

    state.centerOrigin = 'passed';
    state.statusText = `Pasaste ${ConquianEngine.formatCard(passed)}. Turno de Don Ramiro...`;
    startCpuTurn();
  }

  // FASE: CPU_THINKING -> Turno determinista de Don Ramiro con timer cancelable de 750ms
  function startCpuTurn() {
    clearTimers();
    state.phase = 'CPU_THINKING';
    notify();

    activeTimer = setTimeout(() => {
      executeCpuStep1EvaluateCurrentCenter();
    }, 750);
  }

  function executeCpuStep1EvaluateCurrentCenter() {
    if (!state || state.phase !== 'CPU_THINKING') return;

    // 1. Evaluar si Don Ramiro aprovecha la carta actual en el centro
    if (state.centerCard) {
      const validMelds = ConquianEngine.findAllValidMeldsWithCenter(state.centerCard, state.cpuHand);
      const attachOwn = ConquianEngine.findAttachableOwnMeld(state.centerCard, state.cpuMelds);

      if (validMelds.length > 0) {
        const chosenMeld = validMelds[0];
        const usedIds = new Set(chosenMeld.filter(c => c.id !== state.centerCard.id).map(c => c.id));
        state.cpuHand = state.cpuHand.filter(c => !usedIds.has(c.id));
        const val = ConquianEngine.isValidMeld(chosenMeld);
        state.cpuMelds.push({
          id: `cm_${Date.now()}`,
          type: val.type,
          cards: val.sortedCards
        });
        const usedCard = state.centerCard;
        state.lastMeldCardId = usedCard.id;
        state.centerCard = null;
        state.centerOrigin = null;

        if (checkVictoryOrDraw()) return;
        finishCpuTurnAfterUsingCard(usedCard, `bajó una ${val.type === 'set' ? 'tercia' : 'corrida'}`);
        return;
      }

      if (attachOwn) {
        attachOwn.meld.cards = attachOwn.updatedCards;
        const usedCard = state.centerCard;
        state.lastMeldCardId = usedCard.id;
        state.centerCard = null;
        state.centerOrigin = null;

        if (checkVictoryOrDraw()) return;
        finishCpuTurnAfterUsingCard(usedCard, 'pegó carta en su liga');
        return;
      }
    }

    // 2. No le sirvió la carta anterior -> voltea una nueva carta del mazo
    if (state.deck.length === 0) {
      finishGame('DRAW');
      return;
    }

    const flipped = state.deck.pop();
    state.centerCard = flipped;
    state.cpuCenterCardId = flipped.id;
    state.centerOrigin = 'deck';
    state.statusText = `Don Ramiro volteó ${ConquianEngine.formatCard(flipped)} al centro...`;
    notify();

    activeTimer = setTimeout(() => {
      executeCpuStep2EvaluateFlippedCard();
    }, 750);
  }

  function executeCpuStep2EvaluateFlippedCard() {
    if (!state || state.phase !== 'CPU_THINKING' || !state.centerCard) return;

    const flipped = state.centerCard;
    const validMelds = ConquianEngine.findAllValidMeldsWithCenter(flipped, state.cpuHand);
    const attachOwn = ConquianEngine.findAttachableOwnMeld(flipped, state.cpuMelds);

    if (validMelds.length > 0) {
      const chosenMeld = validMelds[0];
      const usedIds = new Set(chosenMeld.filter(c => c.id !== flipped.id).map(c => c.id));
      state.cpuHand = state.cpuHand.filter(c => !usedIds.has(c.id));
      const val = ConquianEngine.isValidMeld(chosenMeld);
      state.cpuMelds.push({
        id: `cm_${Date.now()}`,
        type: val.type,
        cards: val.sortedCards
      });
      state.centerCard = null;
      state.centerOrigin = null;

      state.lastMeldCardId = flipped.id;
      if (checkVictoryOrDraw()) return;
      finishCpuTurnAfterUsingCard(flipped, `bajó una ${val.type === 'set' ? 'tercia' : 'corrida'}`);
      return;
    }

    if (attachOwn) {
      // 65% de las veces pega automáticamente; 35% intenta pasarla para abrir ventana de ¡Ahorcar!
      if (Math.random() < 0.65) {
        attachOwn.meld.cards = attachOwn.updatedCards;
        state.centerCard = null;
        state.centerOrigin = null;

        state.lastMeldCardId = flipped.id;
        if (checkVictoryOrDraw()) return;
        finishCpuTurnAfterUsingCard(flipped, 'pegó carta en su liga');
        return;
      } else {
        const duration = hangDurationMs;
        state.hangDeadline = Date.now() + duration;
        state.centerOrigin = 'passed';
        state.phase = 'CAN_HANG_CPU';
        state.statusText = `⚡ Don Ramiro pasó ${ConquianEngine.formatCard(flipped)} y le encaja en su liga: ¡pulsa ¡Ahorcar!!`;
        notify();

        activeTimer = setTimeout(() => {
          if (state && state.phase === 'CAN_HANG_CPU') {
            resolvePassAfterHangWindow();
          }
        }, duration);
        return;
      }
    }

    // Don Ramiro pasa la carta volteada al jugador
    state.centerOrigin = 'passed';
    state.phase = 'DECIDE_CENTER';
    state.statusText = `Don Ramiro pasó ${ConquianEngine.formatCard(flipped)}. Bájala, pégala o pásala.`;
    state.banterText = randomRamiroQuote();
    notify();
  }

  function finishCpuTurnAfterUsingCard(usedCard, actionDesc) {
    if (state.cpuHand.length > 0) {
      const payCard = ConquianEngine.chooseWorstIsolatedCard(state.cpuHand);
      state.cpuHand = state.cpuHand.filter(c => c.id !== payCard.id);
      state.centerCard = payCard;
      state.centerOrigin = 'discard';
      state.cpuCenterCardId = payCard.id;
      state.phase = 'DECIDE_CENTER';
      state.statusText = `Don Ramiro ${actionDesc} con ${usedCard.label} de ${usedCard.suitName} y pagó ${ConquianEngine.formatCard(payCard)}. ¡Tu turno!`;
    } else {
      state.phase = 'DECIDE_CENTER';
      state.statusText = `Don Ramiro ${actionDesc} y tiene 0 en mano (espera su 9ª carta). ¡Tu turno!`;
    }

    state.banterText = randomRamiroQuote();
    notify();
  }

  // FASE: CAN_HANG_CPU -> Jugador pulsa '⚡ ¡Ahorcar!'
  function hangCpuNow() {
    if (!state || state.phase !== 'CAN_HANG_CPU' || !state.centerCard) return;
    clearTimers();

    const attachOwn = ConquianEngine.findAttachableOwnMeld(state.centerCard, state.cpuMelds);
    if (!attachOwn) {
      resolvePassAfterHangWindow();
      return;
    }

    const forced = state.centerCard;
    state.lastMeldCardId = forced.id;
    attachOwn.meld.cards = attachOwn.updatedCards;
    state.centerCard = null;
    state.centerOrigin = null;
    state.banterText = '¡Me cachaste! Me obligaste a pegar esa carta y pagar descarte...';

    if (checkVictoryOrDraw()) return;

    if (state.cpuHand.length > 0) {
      const payCard = ConquianEngine.chooseWorstIsolatedCard(state.cpuHand);
      state.cpuHand = state.cpuHand.filter(c => c.id !== payCard.id);
      state.centerCard = payCard;
      state.centerOrigin = 'discard';
      state.cpuCenterCardId = payCard.id;
      state.phase = 'DECIDE_CENTER';
      state.statusText = `⚡ ¡Ahorcaste a Don Ramiro con ${forced.label} de ${forced.suitName}! Pagó ${ConquianEngine.formatCard(payCard)}.`;
    } else {
      state.phase = 'DECIDE_CENTER';
      state.statusText = `⚡ ¡Ahorcaste a Don Ramiro con ${forced.label} de ${forced.suitName}!`;
    }
    notify();
  }

  // El jugador pulsa «Dejar pasar» o se agota el tiempo.
  function resolvePassAfterHangWindow() {
    if (!state || state.phase !== 'CAN_HANG_CPU') return;
    clearTimers();
    state.phase = 'DECIDE_CENTER';
    state.statusText = `Carta en mesa: ${ConquianEngine.formatCard(state.centerCard)}. Bájala, pégala o pásala.`;
    notify();
  }

  function checkVictoryOrDraw() {
    ConquianEngine.mergeAdjacentRuns(state.playerMelds);
    ConquianEngine.mergeAdjacentRuns(state.cpuMelds);

    const playerScore = ConquianEngine.countMeldedCards(state.playerMelds);
    const cpuScore = ConquianEngine.countMeldedCards(state.cpuMelds);

    if (playerScore >= 9) {
      finishGame('WIN');
      return true;
    }
    if (cpuScore >= 9) {
      finishGame('LOSE');
      return true;
    }
    if (state.deck.length === 0 && !state.centerCard && state.phase !== 'PAY_DISCARD') {
      finishGame('DRAW');
      return true;
    }
    return false;
  }

  function finishGame(result) {
    clearTimers();
    state.phase = 'GAME_OVER';
    state.gameResult = result;
    if (result === 'WIN') {
      state.statusText = '🏆 ¡Conquián! Bajaste tus 9 cartas combinadas en la mesa.';
      state.banterText = '¡Bien bajadas esas nueve! La revancha va por mi cuenta.';
    } else if (result === 'LOSE') {
      state.statusText = '🃏 Don Ramiro completó sus 9/9 cartas combinadas.';
      state.banterText = '¡Conquián cerrado! Más suerte para la otra mano, sobrino.';
    } else {
      state.statusText = '🤝 ¡Tablas! Se agotaron las 40 cartas del mazo.';
      state.banterText = 'Nos quedamos tablas, estuvo muy cerrada la mano.';
    }
    notify();
  }

  function getSnapshot() {
    return {
      ...state,
      canHangCpu: state.phase === 'CAN_HANG_CPU'
    };
  }

  return {
    subscribe,
    setHangPractice(enabled) { hangDurationMs = enabled ? 8000 : 3500; },
    initGame,
    sortPlayerHand,
    toggleSelectCard,
    executeExchange,
    playerMeldCenter,
    playerAttachCenterToOwnMeld,
    playerPayDiscard,
    playerDrawFromDeck,
    playerPassCenter,
    hangCpuNow,
    resolvePassAfterHangWindow,
    getSnapshot
  };
})();

/**
 * ============================================================================
 * CAPA 4: UIRenderer (Renderizado limpio y responsivo para celular)
 * ============================================================================
 */
const UIRenderer = (() => {
  function getSuitSVG(suitId, px) {
    const style = `width:${px}px;height:${px}px;min-width:${px}px;min-height:${px}px;display:block;flex-shrink:0;`;
    switch (suitId) {
      case 'oros':
        return `<svg viewBox="0 0 36 36" width="${px}" height="${px}" style="${style}" fill="none">
          <circle cx="18" cy="18" r="14" fill="#f59e0b" stroke="#b45309" stroke-width="2.5"/>
          <circle cx="18" cy="18" r="9.5" stroke="#fef08a" stroke-width="1.5" stroke-dasharray="3 2"/>
          <path d="M18 11L20 16L25 18L20 20L18 25L16 20L11 18L16 16L18 11Z" fill="#fef08a"/>
        </svg>`;
      case 'copas':
        return `<svg viewBox="0 0 36 36" width="${px}" height="${px}" style="${style}" fill="none">
          <path d="M10 8H26L24.5 17C24 20.5 21.5 22.5 18 22.5C14.5 22.5 12 20.5 11.5 17L10 8Z" fill="#dc2626" stroke="#991b1b" stroke-width="2"/>
          <path d="M18 22.5V29M12 29H24" stroke="#b45309" stroke-width="2.8" stroke-linecap="round"/>
          <path d="M11 12H25" stroke="#fca5a5" stroke-width="1.5"/>
        </svg>`;
      case 'espadas':
        return `<svg viewBox="0 0 36 36" width="${px}" height="${px}" style="${style}" fill="none">
          <path d="M18 4L21.5 10L20 24H16L14.5 10L18 4Z" fill="#2563eb" stroke="#1e3a8a" stroke-width="1.8"/>
          <path d="M11 24H25" stroke="#d97706" stroke-width="3" stroke-linecap="round"/>
          <path d="M18 24V31" stroke="#78350f" stroke-width="3" stroke-linecap="round"/>
          <circle cx="18" cy="31.5" r="2" fill="#d97706"/>
        </svg>`;
      case 'bastos':
        return `<svg viewBox="0 0 36 36" width="${px}" height="${px}" style="${style}" fill="none">
          <path d="M15 29C14 23 13 14 14.5 8C15.5 5.5 20.5 5.5 21.5 8C23 14 22 23 21 29H15Z" fill="#16a34a" stroke="#14532d" stroke-width="2"/>
          <path d="M14 13L11 11M22 15L25 13M14 20L11 19" stroke="#14532d" stroke-width="2" stroke-linecap="round"/>
          <ellipse cx="18" cy="29.5" rx="4.5" ry="2" fill="#854d0e"/>
        </svg>`;
    }
  }

  function createCardNode(card, { size = 'normal', selected = false, activeCenter = false, recent = false, marginLeftPx = 0, onClick = null, actionLabel = null } = {}) {
    const sizeClass = size === 'meld' ? 'card-size-meld' : size === 'center' ? 'card-size-center' : 'card-size-normal';
    const centerPx = size === 'meld' ? 19 : size === 'center' ? 30 : 26;

    const el = document.createElement(onClick ? 'button' : 'div');
    if (onClick) {
      el.type = 'button';
      el.setAttribute('aria-label', actionLabel || ConquianEngine.formatCard(card));
      if (!actionLabel) el.setAttribute('aria-pressed', String(selected));
    }
    el.className = `spanish-card ${sizeClass} ${selected ? 'selected' : ''} ${activeCenter ? 'faceup-active' : ''} ${recent ? 'recent-card' : ''}`;
    if (marginLeftPx !== 0) {
      el.style.marginLeft = `${marginLeftPx}px`;
    }

    el.innerHTML = `
      <span class="card-rank card-rank-top" style="color:${card.color}">${card.label}</span>
      <div class="card-suit" aria-hidden="true">${getSuitSVG(card.suit, centerPx)}</div>
      <span class="card-rank card-rank-bottom" style="color:${card.color}" aria-hidden="true">${card.label}</span>
    `;

    if (onClick) {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
    }

    return el;
  }

  function renderMeldsArea(containerId, badgeId, melds, isPlayer, state) {
    const container = document.getElementById(containerId);
    const badge = document.getElementById(badgeId);
    const count = ConquianEngine.countMeldedCards(melds);
    badge.textContent = `${count} / 9`;
    container.innerHTML = '';

    if (melds.length === 0) {
      const msg = document.createElement('span');
      msg.className = 'text-[11px] text-white/35 italic mx-auto text-center px-2';
      msg.textContent = isPlayer
        ? 'Combina la carta en mesa con 2+ cartas de tu mano'
        : 'Sin ligas bajadas';
      container.appendChild(msg);
      return;
    }

    const canAttachNow = isPlayer && state.phase === 'DECIDE_CENTER' && state.centerCard !== null;

    melds.forEach(meld => {
      const validTarget = canAttachNow && Boolean(ConquianEngine.canAttachToMeld(state.centerCard, meld));
      const recent = meld.cards.some(card => card.id === state.lastMeldCardId);
      const group = document.createElement(validTarget ? 'button' : 'div');
      group.className = `flex items-center p-1 rounded-xl transition shrink-0 ${
        validTarget
          ? 'bg-white/5 border border-white/10 cursor-pointer'
          : 'bg-white/5 border border-white/10'
      }`;

      if (recent) group.classList.add('recent-meld');
      if (validTarget) {
        group.type = 'button';
        group.setAttribute('aria-label', `Pegar a liga de ${meld.cards.map(ConquianEngine.formatCard).join(', ')}`);
        group.addEventListener('click', () => GameStore.playerAttachCenterToOwnMeld(meld.id));
      }

      meld.cards.forEach((c, idx) => {
        group.appendChild(createCardNode(c, {
          size: 'meld',
          recent: c.id === state.lastMeldCardId,
          marginLeftPx: idx === 0 ? 0 : -13
        }));
      });

      container.appendChild(group);
    });
  }

  function render(state) {
    if (!state) return;

    // 1. Header y Marcador Don Ramiro
    const cpuMelded = ConquianEngine.countMeldedCards(state.cpuMelds);
    const handCount = state.cpuHand.length;
    document.getElementById('cpu-stats-badge').textContent = `${cpuMelded}/9 en mesa`;
    document.getElementById('cpu-hand-count').textContent = `${handCount} ${handCount === 1 ? 'carta' : 'cartas'}`;
    const cpuHand = document.getElementById('cpu-hand');
    cpuHand.disabled = state.phase !== 'EXCHANGE' || state.selectedIds.size !== 1;
    if (cpuHand.childElementCount !== handCount) {
      cpuHand.replaceChildren(...Array.from({ length: handCount }, (_, index) => {
        const back = document.createElement('span');
        back.className = 'ramiro-card';
        back.style.setProperty('--fan-angle', `${(index - (handCount - 1) / 2) * 4}deg`);
        back.setAttribute('aria-hidden', 'true');
        return back;
      }));
    }

    const pill = document.getElementById('turn-pill');
    const phaseMap = {
      EXCHANGE: { text: 'Cambio Inicial', cls: 'bg-amber-400 text-slate-950 border-amber-200 pulse-action' },
      DECIDE_CENTER: { text: 'Tu Turno', cls: 'bg-emerald-400 text-slate-950 border-emerald-200' },
      PAY_DISCARD: { text: 'Paga Descarte', cls: 'bg-rose-500 text-white border-rose-300 pulse-danger' },
      CPU_THINKING: { text: 'Don Ramiro...', cls: 'bg-indigo-500/45 text-indigo-100 border-indigo-400/50' },
      CAN_HANG_CPU: { text: '¡Ahorcar!', cls: 'bg-rose-600 text-white border-rose-300 pulse-danger' },
      GAME_OVER: { text: 'Fin de Mano', cls: 'bg-amber-400 text-slate-950 border-amber-200' }
    };
    const pInfo = phaseMap[state.phase] || phaseMap.DECIDE_CENTER;
    pill.textContent = pInfo.text;
    pill.className = `px-2 py-1 rounded-full text-[9px] sm:text-[10px] font-extrabold tracking-wide uppercase shadow-md border shrink-0 ${pInfo.cls}`;

    // 2. Mensajes de Estado y Picardía
    document.getElementById('status-message').textContent = state.statusText;
    document.getElementById('cpu-banter-text').textContent = `“${state.banterText}”`;

    // 3. Toast de Intercambio
    const swapToast = document.getElementById('swap-toast');
    if (state.swapInfo) {
      document.getElementById('swap-gave-label').textContent = state.swapInfo.gave;
      document.getElementById('swap-got-label').textContent = state.swapInfo.got;
      swapToast.classList.remove('hidden');
      swapToast.classList.add('flex');
    } else {
      swapToast.classList.add('hidden');
      swapToast.classList.remove('flex');
    }

    // 4. Mazo y Carta en Mesa
    document.getElementById('deck-count').textContent = state.deck.length;
    document.getElementById('deck-pile').disabled = state.phase !== 'DECIDE_CENTER' || Boolean(state.centerCard);
    const centerSlot = document.getElementById('center-card-slot');
    const centerLabel = document.getElementById('center-card-label');
    centerSlot.innerHTML = '';

    if (state.centerCard) {
      centerSlot.appendChild(createCardNode(state.centerCard, {
        size: 'center',
        activeCenter: true,
        recent: state.centerCard.id === state.cpuCenterCardId,
        onClick: state.phase === 'DECIDE_CENTER' ? GameStore.playerMeldCenter : null,
        actionLabel: `Bajar selección con ${ConquianEngine.formatCard(state.centerCard)}`
      }));
      centerLabel.textContent = state.centerOrigin === 'deck'
        ? (state.centerCard.id === state.cpuCenterCardId ? 'Volteó Don Ramiro' : 'Volteada')
        : state.centerOrigin === 'passed'
        ? 'Pasada'
        : (state.centerCard.id === state.cpuCenterCardId ? 'Descarte de Don Ramiro' : 'Descarte');
    } else {
      centerSlot.innerHTML = `<span class="text-[10px] text-white/45 text-center px-1 leading-tight">Centro vacío</span>`;
      centerLabel.textContent = 'Carta en Mesa';
    }

    // 5. Ligas en Mesa
    renderMeldsArea('cpu-melds-area', 'cpu-goal-badge', state.cpuMelds, false, state);
    renderMeldsArea('player-melds-area', 'player-goal-badge', state.playerMelds, true, state);

    // 6. Mano del Jugador (Solapamiento calculado dinámicamente para ancho móvil)
    const handEl = document.getElementById('player-hand');
    handEl.innerHTML = '';
    const n = state.playerHand.length;
    document.getElementById('player-hand-label').textContent = `Tu Mano (${n} ${n === 1 ? 'carta' : 'cartas'})`;

    if (n === 0) {
      const empty = document.createElement('span');
      empty.className = 'text-xs text-amber-200/80 italic self-center';
      empty.textContent = '0 cartas en mano • Esperando 9ª carta del centro';
      handEl.appendChild(empty);
    } else {
      const availW = (handEl.clientWidth || 320) - 12;
      const cardW = 56;
      let overlap = 0;
      if (n > 1) {
        const rawW = n * cardW;
        if (rawW > availW) {
          overlap = -Math.ceil((rawW - availW) / (n - 1));
          overlap = Math.max(overlap, -21);
        } else {
          overlap = n >= 7 ? -11 : n >= 5 ? -5 : 4;
        }
      }

      state.playerHand.forEach((card, idx) => {
        const isSel = state.selectedIds.has(card.id);
        const node = createCardNode(card, {
          size: 'normal',
          selected: isSel,
          marginLeftPx: idx === 0 ? 0 : overlap,
          onClick: ['EXCHANGE', 'DECIDE_CENTER', 'PAY_DISCARD'].includes(state.phase)
            ? () => GameStore.toggleSelectCard(card.id)
            : null
        });
        node.style.zIndex = isSel ? 45 : (idx + 1);
        handEl.appendChild(node);
      });
    }

    // 7. Botones Inferiores Contextuales
    renderTableActions(state);

    const finished = state.phase === 'GAME_OVER';
    const result = document.getElementById('game-result');
    result.hidden = !finished;
    if (finished) {
      const titles = { WIN: '¡Ganaste!', LOSE: 'Ganó Don Ramiro', DRAW: 'Empate' };
      const playerScore = ConquianEngine.countMeldedCards(state.playerMelds);
      document.getElementById('gameover-title').textContent =
        `${titles[state.gameResult]} · Tú ${playerScore}/9 · Don Ramiro ${cpuMelded}/9`;
    }
    for (const id of ['btn-sort-rank', 'btn-sort-suit']) {
      document.getElementById(id).disabled = finished;
    }
  }

  function renderTableActions(state) {
    const tray = document.getElementById('table-tray');
    const paying = state.phase === 'PAY_DISCARD';
    const passing = state.phase === 'DECIDE_CENTER' && Boolean(state.centerCard);
    tray.disabled = paying ? state.selectedIds.size !== 1 : !passing;
    const incoming = passing && state.centerCard.id === state.cpuCenterCardId;
    document.getElementById('tray-label').textContent =
      paying ? 'Pagar descarte' : incoming ? 'Rechazar carta' : 'Pasar carta';
    tray.onclick = paying ? GameStore.playerPayDiscard : GameStore.playerPassCenter;

    const exchange = state.phase === 'EXCHANGE';
    const hang = state.phase === 'CAN_HANG_CPU';
    document.getElementById('skip-exchange').hidden = !exchange;
    document.getElementById('hang-action').hidden = !hang;
    document.getElementById('skip-hang').hidden = !hang;
    document.getElementById('special-actions').hidden = !exchange && !hang;
  }

  return { render };
})();

/**
 * ============================================================================
 * INICIALIZACIÓN Y ENLACE DE EVENTOS GLOBALES
 * ============================================================================
 */
function setupFullscreen() {
  const button = document.getElementById('btn-fullscreen');
  const message = document.getElementById('fullscreen-message');
  const icon = button.querySelector('path');

  document.addEventListener('fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    button.setAttribute('aria-pressed', String(active));
    button.title = active ? 'Salir de pantalla completa' : 'Pantalla completa';
    icon.setAttribute('d', active
      ? 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5'
      : 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5');
    message.textContent = '';
  });

  button.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      message.textContent = 'Tu navegador no permite cambiar a pantalla completa aquí.';
    }
  });
}

function bootstrap() {
  setupFullscreen();

  const practice = document.getElementById('hang-practice');
  const countdown = document.getElementById('hang-countdown');
  practice.addEventListener('change', () => GameStore.setHangPractice(practice.checked));
  GameStore.setHangPractice(practice.checked);

  let countdownInterval;
  GameStore.subscribe(state => {
    UIRenderer.render(state);
    clearInterval(countdownInterval);
    countdown.textContent = '';
    if (state.phase === 'CAN_HANG_CPU') {
      const updateCountdown = () => {
        const seconds = Math.max(0, (state.hangDeadline - Date.now()) / 1000);
        countdown.textContent = `Tiempo para ahorcar: ${seconds.toFixed(1).replace('.', ',')} s`;
      };
      updateCountdown();
      countdownInterval = setInterval(updateCountdown, 100);
    }
  });

  document.getElementById('deck-pile').addEventListener('click', GameStore.playerDrawFromDeck);

  document.getElementById('btn-sort-rank').addEventListener('click', () => GameStore.sortPlayerHand('rank'));
  document.getElementById('btn-sort-suit').addEventListener('click', () => GameStore.sortPlayerHand('suit'));

  document.getElementById('cpu-hand').addEventListener('click', () => GameStore.executeExchange(false));
  document.getElementById('skip-exchange').addEventListener('click', () => GameStore.executeExchange(true));
  document.getElementById('hang-action').addEventListener('click', GameStore.hangCpuNow);
  document.getElementById('skip-hang').addEventListener('click', GameStore.resolvePassAfterHangWindow);

  const rulesModal = document.getElementById('modal-rules');
  document.getElementById('btn-rules').addEventListener('click', () => {
    rulesModal.classList.remove('hidden');
    rulesModal.classList.add('flex');
  });
  const closeRules = () => {
    rulesModal.classList.add('hidden');
    rulesModal.classList.remove('flex');
  };
  document.getElementById('btn-close-rules').addEventListener('click', closeRules);
  document.getElementById('btn-accept-rules').addEventListener('click', closeRules);

  document.getElementById('btn-restart').addEventListener('click', () => GameStore.initGame());
  document.getElementById('btn-play-again').addEventListener('click', () => GameStore.initGame());

  window.addEventListener('resize', () => {
    const snap = GameStore.getSnapshot();
    if (snap) UIRenderer.render(snap);
  });

  GameStore.initGame();
}

if (typeof module === 'object' && module.exports) {
  module.exports = ConquianEngine;
} else if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
