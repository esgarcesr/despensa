// Lógica pura de la despensa: sin DOM ni red, para poder probarla aparte.

export const LEVELS = [
  { value: 0, label: 'Agotado' },
  { value: 1, label: 'Poco' },
  { value: 2, label: 'Medio' },
  { value: 3, label: 'Lleno' },
];

export const SECTIONS = [
  { name: 'Despensa', emoji: '🥫' },
  { name: 'Refrigerador', emoji: '🧊' },
  { name: 'Congelador', emoji: '❄️' },
  { name: 'Frutas y verduras', emoji: '🥦' },
  { name: 'Aseo', emoji: '🧼' },
  { name: 'Baño', emoji: '🧻' },
  { name: 'Mascotas', emoji: '🐾' },
  { name: 'Otros', emoji: '📦' },
];

export const CHAINS = ['Jumbo', 'Lider', 'Santa Isabel', 'Unimarc', 'Tottus'];

// Orden de pasillo por defecto para ordenar la lista de compras (idea de AnyList).
export const CATEGORIES = [
  'Frutas y verduras', 'Panadería', 'Carnes', 'Lácteos y huevos', 'Congelados',
  'Abarrotes', 'Desayuno', 'Bebidas', 'Limpieza', 'Higiene personal', 'Mascotas', 'Otros',
];

const EMOJI_HINTS = [
  [/pasta de dientes|dental/, '🪥'],
  [/leche|yogur/, '🥛'], [/pan\b|marraqueta|hallulla/, '🍞'], [/huevo/, '🥚'],
  [/arroz/, '🍚'], [/fideo|pasta|tallar/, '🍝'], [/queso/, '🧀'], [/mantequilla/, '🧈'],
  [/caf[eé]/, '☕'], [/t[eé]\b/, '🍵'], [/az[uú]car|sal\b/, '🧂'], [/aceite/, '🫒'],
  [/pollo/, '🍗'], [/carne|vacuno/, '🥩'], [/pescado|at[uú]n|salm[oó]n/, '🐟'],
  [/manzana/, '🍎'], [/pl[aá]tano/, '🍌'], [/palta/, '🥑'], [/tomate/, '🍅'],
  [/papa/, '🥔'], [/cebolla/, '🧅'], [/lechuga/, '🥬'], [/agua/, '💧'],
  [/bebida|jugo/, '🧃'], [/vino/, '🍷'], [/cerveza/, '🍺'], [/galleta/, '🍪'],
  [/papel|confort|toalla/, '🧻'], [/detergente|suavizante|cloro|lavaloza/, '🧴'],
  [/jab[oó]n/, '🧼'], [/shampoo|champ[uú]|acondicionador/, '🧴'],   [/esponja/, '🧽'], [/bolsa/, '🛍️'], [/perro|gato|mascota/, '🐾'],
];

export function guessEmoji(name, section) {
  const n = (name || '').toLowerCase();
  for (const [re, emoji] of EMOJI_HINTS) if (re.test(n)) return emoji;
  const s = SECTIONS.find((x) => x.name === section);
  return s ? s.emoji : '📦';
}

export function guessCategory(section) {
  const map = {
    'Refrigerador': 'Lácteos y huevos', 'Congelador': 'Congelados',
    'Frutas y verduras': 'Frutas y verduras', 'Aseo': 'Limpieza',
    'Baño': 'Higiene personal', 'Mascotas': 'Mascotas', 'Despensa': 'Abarrotes',
  };
  return map[section] || 'Otros';
}

const hasNumber = (v) => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));

// Prioridad: "ya" (comprar ya), "pronto" o "ok" (suficiente).
// Regla de stock mínimo tomada de Grocy: por cantidad si se lleva cantidad, o por nivel.
// Bajo el mínimo = comprar ya; justo en el mínimo = pronto.
export function priority(item) {
  if (Number(item.level) === 0) return 'ya';
  if (hasNumber(item.quantity) && hasNumber(item.min_quantity)) {
    const q = Number(item.quantity);
    const min = Number(item.min_quantity);
    if (q <= 0 || q < min) return 'ya';
    if (q === min) return 'pronto';
    return 'ok';
  }
  const minLevel = hasNumber(item.min_level) ? Number(item.min_level) : 1;
  if (Number(item.level) < minLevel) return 'ya';
  if (Number(item.level) === minLevel) return 'pronto';
  return 'ok';
}

// Paso automático de la despensa a la lista (idea de KitchenPal): todo lo que no está "ok",
// más lo que alguien agregó a mano.
export function isOnList(item) {
  return Boolean(item.manual_list) || priority(item) !== 'ok';
}

export function groupByPriority(items) {
  const out = { ya: [], pronto: [], ok: [] };
  for (const it of items) out[priority(it)].push(it);
  for (const k of Object.keys(out)) out[k].sort(byName);
  return out;
}

export function byName(a, b) {
  return (a.name || '').localeCompare(b.name || '', 'es');
}

// Lista de compras agrupada por pasillo, en el orden de CATEGORIES.
export function shoppingList(items) {
  const onList = items.filter(isOnList);
  const groups = new Map();
  for (const it of onList) {
    const cat = it.category || guessCategory(it.section);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(it);
  }
  const order = (c) => {
    const i = CATEGORIES.indexOf(c);
    return i === -1 ? CATEGORIES.length : i;
  };
  return [...groups.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0], 'es'))
    .map(([category, list]) => ({
      category,
      items: list.sort((a, b) => (priority(a) === 'ya' ? 0 : 1) - (priority(b) === 'ya' ? 0 : 1) || byName(a, b)),
    }));
}

// Lo que cambia al marcar "comprado": la despensa vuelve a lleno (o a la cantidad comprada).
export function boughtPatch(item, boughtQuantity) {
  const patch = { level: 3, manual_list: false };
  if (hasNumber(item.quantity) && hasNumber(boughtQuantity)) {
    patch.quantity = Number(item.quantity) + Number(boughtQuantity);
  }
  return patch;
}

// Al bajar el nivel con cantidad registrada, no se toca la cantidad; solo el nivel.
export function nextLevelDown(level) {
  return Math.max(0, Number(level) - 1);
}

export function pricesFor(prices, itemId) {
  return prices.filter((p) => p.item_id === itemId);
}

export function isOffer(p, minDiscountPct = 0) {
  if (!hasNumber(p.price) || !hasNumber(p.regular_price)) return false;
  const price = Number(p.price);
  const regular = Number(p.regular_price);
  if (!(price < regular) || regular <= 0) return false;
  return ((regular - price) / regular) * 100 >= minDiscountPct;
}

export function discountPct(p) {
  return Math.round(((Number(p.regular_price) - Number(p.price)) / Number(p.regular_price)) * 100);
}

// Ofertas solo para lo que está en la lista (lo que se acaba o se agregó a mano).
export function offersForList(items, prices, activeChains, minDiscountPct = 0) {
  const chains = new Set(activeChains);
  const listIds = new Map(items.filter(isOnList).map((it) => [it.id, it]));
  return prices
    .filter((p) => listIds.has(p.item_id) && chains.has(p.chain) && isOffer(p, minDiscountPct))
    .map((p) => ({ item: listIds.get(p.item_id), price: p, pct: discountPct(p) }))
    .sort((a, b) => b.pct - a.pct);
}

// Total estimado de la lista por supermercado (Listonic) y comparación (Carriapp).
export function totalsByChain(items, prices, activeChains) {
  const list = items.filter(isOnList);
  return activeChains
    .map((chain) => {
      let total = 0;
      let priced = 0;
      for (const it of list) {
        const p = prices.find((x) => x.item_id === it.id && x.chain === chain && hasNumber(x.price));
        if (p) {
          total += Number(p.price);
          priced += 1;
        }
      }
      return { chain, total, priced, count: list.length };
    })
    .sort((a, b) => b.priced - a.priced || a.total - b.total);
}

// Supermercado más barato entre los que tienen precio para toda la lista.
export function cheapestChain(totals) {
  const full = totals.filter((t) => t.count > 0 && t.priced === t.count);
  if (!full.length) return null;
  return full.reduce((best, t) => (t.total < best.total ? t : best));
}

// Precio más bajo por producto, para marcarlo en la lista.
export function bestPrice(prices, itemId, activeChains) {
  const chains = new Set(activeChains);
  const list = prices.filter((p) => p.item_id === itemId && chains.has(p.chain) && hasNumber(p.price));
  if (!list.length) return null;
  return list.reduce((best, p) => (Number(p.price) < Number(best.price) ? p : best));
}

export function formatCLP(n) {
  if (!hasNumber(n)) return '';
  return '$' + Math.round(Number(n)).toLocaleString('es-CL');
}
