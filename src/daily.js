// Carta del día: igual para todas las personas y sin servidor.
// El mazo se baraja una sola vez con semilla fija y se recorre en orden, una carta por fecha:
// ninguna se repite hasta agotar el mazo y dos días seguidos no comparten categoría.
// Al cambiar el número de cartas cambia el orden; la carta de hoy ya desvelada se conserva aparte.
const SEED = 20260101;

const random = (seed) => () => { // mulberry32
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const dailyOrder = (deck) => {
  const order = [...deck];
  const next = random(SEED);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  // Separa categorías contiguas; el orden es circular, así que el último también linda con el primero.
  const n = order.length;
  const cat = (i) => order[(i + n) % n].categoria;
  const clash = (i) => cat(i) === cat(i - 1) || cat(i) === cat(i + 1);
  for (let i = 0; i < n; i++) {
    if (cat(i) !== cat(i - 1)) continue;
    for (let k = 2; k < n - 1; k++) {
      const j = (i + k) % n;
      [order[i], order[j]] = [order[j], order[i]];
      if (!clash(i) && !clash(j)) break;
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  return order;
};

let cache = { deck: null, order: [] };
export const dailyCardFor = (deck, dateKey) => {
  if (cache.deck !== deck) cache = { deck, order: dailyOrder(deck) };
  const n = cache.order.length;
  if (n === 0) return undefined;
  const day = Math.round(Date.parse(`${dateKey}T00:00:00Z`) / 86400000);
  return cache.order[((day % n) + n) % n];
};
