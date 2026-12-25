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

export const CHAINS = ['Jumbo', 'Lider', 'Santa Isabel', 'Tottus', 'Unimarc', 'PedidosYa Market', 'Mercado Libre', 'Sodimac', 'Easy'];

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
// Importancia (meta.importance): lo esencial avisa antes; lo opcional, solo cuando se acaba.
export const IMPORTANCE = [
  { value: 'esencial', label: 'Esencial', hint: 'Avisa con un nivel de anticipación' },
  { value: 'normal', label: 'Normal', hint: 'Avisa en el nivel mínimo' },
  { value: 'opcional', label: 'Opcional', hint: 'Avisa solo cuando se acaba' },
];
export function importanceOf(item) {
  const v = item && item.meta && item.meta.importance;
  return IMPORTANCE.some((x) => x.value === v) ? v : 'normal';
}
// Nivel desde el que el producto pasa a "Pronto", según su importancia.
export function alertLevel(item) {
  const base = hasNumber(item.min_level) ? Number(item.min_level) : 1;
  const imp = importanceOf(item);
  if (imp === 'esencial') return Math.min(2, base + 1);
  if (imp === 'opcional') return Math.max(0, base - 1);
  return base;
}

export function priority(item) {
  if (Number(item.level) === 0) return 'ya';
  const imp = importanceOf(item);
  if (hasNumber(item.quantity) && hasNumber(item.min_quantity)) {
    const q = Number(item.quantity);
    const min = Number(item.min_quantity);
    if (q <= 0) return 'ya';
    if (imp === 'opcional') return q < min ? 'pronto' : 'ok';
    if (q < min) return 'ya';
    if (q === min || (imp === 'esencial' && q <= min * 1.5)) return 'pronto';
    return 'ok';
  }
  const minLevel = alertLevel(item);
  if (Number(item.level) < minLevel) return 'ya';
  if (Number(item.level) === minLevel) return 'pronto';
  return 'ok';
}

// Cuándo cambiaría de alerta (Suficiente → Pronto → Comprar ya), proyectando el consumo
// de forma lineal entre la última compra y la fecha estimada en que se acaba.
export function nextAlertChange(item, now = new Date()) {
  const cur = priority(item);
  if (cur === 'ya') return null;
  const pr = predictRunOut(item, now);
  if (!pr) return null;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const out = Date.parse(pr.date + 'T12:00:00');
  const interval = pr.everyDays * DAY;
  const tracksQty = hasNumber(item.quantity) && hasNumber(item.min_quantity);
  let target;
  let at;
  if (cur === 'ok' && !tracksQty) {
    target = 'pronto';
    at = out - interval * (alertLevel(item) / 3);
  } else {
    target = 'ya';
    const lvl = alertLevel(item);
    at = tracksQty || lvl <= 1 ? out : out - interval * ((lvl - 1) / 3);
  }
  const days = Math.max(0, Math.round((at - nowMs) / DAY));
  return { to: target, date: new Date(at).toISOString().slice(0, 10), days };
}

// Paso automático de la despensa a la lista (idea de KitchenPal): todo lo que no está "ok",
// más lo que alguien agregó a mano.
// Reglas automáticas (Ajustes): agregar lo que se acabaría pronto según las compras anteriores (Pantry Check)
// y lo que se compra cada cierta cantidad de días (lista recurrente).
export const listRules = { predictDays: 0 };
export function setListRules(r) { Object.assign(listRules, r); }

export function listReason(item, now = new Date()) {
  if (item.manual_list) return 'manual';
  const p = priority(item);
  if (p !== 'ok') return p;
  if (listRules.predictDays > 0) {
    const pr = predictRunOut(item, now);
    if (pr && pr.daysLeft <= listRules.predictDays) return 'prediccion';
  }
  const every = item.meta && Number(item.meta.every_days);
  if (every > 0) {
    const buys = (item.history || []).filter((e) => e.t === 'buy');
    const last = buys.length ? new Date(buys[buys.length - 1].at) : (item.created_at ? new Date(item.created_at) : null);
    if (last && (now - last) / 86400000 >= every) return 'recurrente';
  }
  return null;
}

export function isOnList(item, now = new Date()) {
  return listReason(item, now) !== null;
}

// "Sueles comprar" (Listonic): lo que se ha comprado dos veces o más y ya va tocando, aunque no esté en la lista.
export function suggestions(items, now = new Date(), n = 6) {
  return items
    .filter((it) => !isOnList(it, now))
    .map((it) => {
      const buys = (it.history || []).filter((e) => e.t === 'buy').map((e) => new Date(e.at).getTime()).sort((a, b) => a - b);
      if (buys.length < 2) return null;
      const gaps = buys.slice(1).map((t, i) => t - buys[i]);
      const every = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const since = now.getTime() - buys[buys.length - 1];
      return every > 0 ? { item: it, ratio: since / every, everyDays: Math.max(1, Math.round(every / 86400000)) } : null;
    })
    .filter((x) => x && x.ratio >= 0.6)
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, n);
}

// Canasta repartida (Carriapp): cada producto en la tienda donde está más barato.
export function splitBasket(items, prices, activeChains) {
  const chains = new Set(activeChains);
  const list = items.filter((it) => isOnList(it));
  const byChain = new Map();
  let total = 0;
  let missing = 0;
  for (const it of list) {
    const ps = prices.filter((p) => p.item_id === it.id && chains.has(p.chain) && hasNumber(p.price));
    if (!ps.length) { missing += 1; continue; }
    const best = ps.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a));
    if (!byChain.has(best.chain)) byChain.set(best.chain, { chain: best.chain, items: [], total: 0 });
    const g = byChain.get(best.chain);
    g.items.push(it);
    g.total += Number(best.price);
    total += Number(best.price);
  }
  return { groups: [...byChain.values()].sort((a, b) => b.total - a.total), total, missing, count: list.length };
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
  const onList = items.filter((it) => isOnList(it));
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
  const listIds = new Map(items.filter((it) => isOnList(it)).map((it) => [it.id, it]));
  return prices
    .filter((p) => listIds.has(p.item_id) && chains.has(p.chain) && isOffer(p, minDiscountPct))
    .map((p) => ({ item: listIds.get(p.item_id), price: p, pct: discountPct(p) }))
    .sort((a, b) => b.pct - a.pct);
}

// Total estimado de la lista por supermercado (Listonic) y comparación (Carriapp).
export function totalsByChain(items, prices, activeChains) {
  const list = items.filter((it) => isOnList(it));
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

// ---------- Lista base de productos comunes en Chile ----------
// [nombre, sección, pasillo]. Se carga desde Ajustes y cada persona desmarca lo que no usa.
export const BASE_PRODUCTS = [
  ['Arroz', 'Despensa', 'Abarrotes'], ['Fideos', 'Despensa', 'Abarrotes'], ['Aceite', 'Despensa', 'Abarrotes'],
  ['Sal', 'Despensa', 'Abarrotes'], ['Azúcar', 'Despensa', 'Abarrotes'], ['Harina', 'Despensa', 'Abarrotes'],
  ['Lentejas', 'Despensa', 'Abarrotes'], ['Porotos', 'Despensa', 'Abarrotes'], ['Garbanzos', 'Despensa', 'Abarrotes'],
  ['Atún en lata', 'Despensa', 'Abarrotes'], ['Choclo en lata', 'Despensa', 'Abarrotes'], ['Arvejas en lata', 'Despensa', 'Abarrotes'],
  ['Salsa de tomate', 'Despensa', 'Abarrotes'], ['Mayonesa', 'Despensa', 'Abarrotes'], ['Ketchup', 'Despensa', 'Abarrotes'],
  ['Mostaza', 'Despensa', 'Abarrotes'], ['Vinagre', 'Despensa', 'Abarrotes'], ['Caldo en cubos', 'Despensa', 'Abarrotes'],
  ['Orégano', 'Despensa', 'Abarrotes'], ['Pimienta', 'Despensa', 'Abarrotes'], ['Comino', 'Despensa', 'Abarrotes'],
  ['Galletas', 'Despensa', 'Abarrotes'], ['Pan de molde', 'Despensa', 'Panadería'], ['Avena', 'Despensa', 'Desayuno'],
  ['Cereal', 'Despensa', 'Desayuno'], ['Café', 'Despensa', 'Desayuno'], ['Té', 'Despensa', 'Desayuno'],
  ['Mermelada', 'Despensa', 'Desayuno'], ['Agua mineral', 'Despensa', 'Bebidas'], ['Jugo', 'Despensa', 'Bebidas'],
  ['Leche', 'Refrigerador', 'Lácteos y huevos'], ['Huevos', 'Refrigerador', 'Lácteos y huevos'], ['Yogur', 'Refrigerador', 'Lácteos y huevos'],
  ['Queso', 'Refrigerador', 'Lácteos y huevos'], ['Quesillo', 'Refrigerador', 'Lácteos y huevos'], ['Mantequilla', 'Refrigerador', 'Lácteos y huevos'],
  ['Crema', 'Refrigerador', 'Lácteos y huevos'], ['Jamón', 'Refrigerador', 'Carnes'],
  ['Pechuga de pollo', 'Congelador', 'Carnes'], ['Carne molida', 'Congelador', 'Carnes'], ['Pescado', 'Congelador', 'Carnes'],
  ['Hamburguesas', 'Congelador', 'Congelados'], ['Verduras congeladas', 'Congelador', 'Congelados'], ['Helado', 'Congelador', 'Congelados'],
  ['Plátanos', 'Frutas y verduras', 'Frutas y verduras'], ['Manzanas', 'Frutas y verduras', 'Frutas y verduras'], ['Naranjas', 'Frutas y verduras', 'Frutas y verduras'],
  ['Limones', 'Frutas y verduras', 'Frutas y verduras'], ['Paltas', 'Frutas y verduras', 'Frutas y verduras'], ['Tomates', 'Frutas y verduras', 'Frutas y verduras'],
  ['Papas', 'Frutas y verduras', 'Frutas y verduras'], ['Cebollas', 'Frutas y verduras', 'Frutas y verduras'], ['Ajo', 'Frutas y verduras', 'Frutas y verduras'],
  ['Lechuga', 'Frutas y verduras', 'Frutas y verduras'], ['Zanahorias', 'Frutas y verduras', 'Frutas y verduras'], ['Pimentón', 'Frutas y verduras', 'Frutas y verduras'],
  ['Detergente', 'Aseo', 'Limpieza'], ['Suavizante', 'Aseo', 'Limpieza'], ['Lavaloza', 'Aseo', 'Limpieza'],
  ['Cloro', 'Aseo', 'Limpieza'], ['Limpiador multiuso', 'Aseo', 'Limpieza'], ['Limpiavidrios', 'Aseo', 'Limpieza'],
  ['Desinfectante', 'Aseo', 'Limpieza'], ['Esponjas', 'Aseo', 'Limpieza'], ['Bolsas de basura', 'Aseo', 'Limpieza'],
  ['Toalla de papel', 'Aseo', 'Limpieza'], ['Papel aluminio', 'Aseo', 'Limpieza'], ['Film plástico', 'Aseo', 'Limpieza'],
  ['Papel higiénico', 'Baño', 'Higiene personal'], ['Shampoo', 'Baño', 'Higiene personal'], ['Acondicionador', 'Baño', 'Higiene personal'],
  ['Jabón', 'Baño', 'Higiene personal'], ['Pasta de dientes', 'Baño', 'Higiene personal'], ['Cepillo de dientes', 'Baño', 'Higiene personal'],
  ['Hilo dental', 'Baño', 'Higiene personal'], ['Desodorante', 'Baño', 'Higiene personal'], ['Pañuelos desechables', 'Baño', 'Higiene personal'],
  ['Máquinas de afeitar', 'Baño', 'Higiene personal'], ['Toallas húmedas', 'Baño', 'Higiene personal'],
];

// Productos de la lista base que el hogar todavía no tiene (comparando nombres sin mayúsculas ni tildes).
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
export function missingBaseProducts(items) {
  const have = new Set(items.map((it) => plain(it.name)));
  return BASE_PRODUCTS.filter(([name]) => !have.has(plain(name)));
}

// Sección probable de un producto nuevo según su nombre.
const SECTION_HINTS = [
  [/detergente|suavizante|lavaloza|cloro|limpia|desinfect|esponja|bolsa.*basura|quitagrasa|toalla de papel|nova|aluminio|film/, 'Aseo'],
  [/papel higi|confort|shampoo|champ|acondicionador|jab[oó]n|pasta dental|pasta de dientes|cepillo|desodorante|hilo dental|pa[nñ]uelo|afeitar|toallas? (higi|h[uú]med)/, 'Baño'],
  [/helado|congelad|hamburguesa|nugget/, 'Congelador'],
  [/leche|yogur|queso|quesillo|mantequilla|margarina|crema|jam[oó]n|huevo|manjar/, 'Refrigerador'],
  [/pasta de tomate|salsa de tomate|pur[eé] de tomate|tomates? en lata|en lata|conserva/, 'Despensa'],
  [/pl[aá]tano|manzana|naranja|lim[oó]n|palta|tomate|papa\b|papas\b|cebolla|ajo\b|lechuga|zanahoria|piment[oó]n|pepino|zapallo|fruta|verdura/, 'Frutas y verduras'],
  [/perro|gato|mascota|arena sanitaria/, 'Mascotas'],
];
export function guessSection(name) {
  const n = (name || '').toLowerCase();
  for (const [re, section] of SECTION_HINTS) if (re.test(n)) return section;
  return 'Despensa';
}

// ---------- Producto desde un enlace de supermercado ----------
const CHAIN_HOSTS = [
  [/(^|\.)jumbo\.cl$/, 'Jumbo'], [/(^|\.)lider\.cl$/, 'Lider'], [/(^|\.)santaisabel\.cl$/, 'Santa Isabel'],
  [/(^|\.)unimarc\.cl$/, 'Unimarc'], [/(^|\.)tottus\.cl$/, 'Tottus'],
  [/(^|\.)pedidosya\.cl$/, 'PedidosYa Market'], [/(^|\.)mercadolibre\.cl$/, 'Mercado Libre'],
];
const NOISE = new Set(['p', 'ip', 'product', 'products', 'producto', 'productos', 'sku', 'supermercado', 'catalogo', 'catalog', 'articulo', 'item', 'tottus-cl', 'es', 'cl', 'mlc', 'jm', 'up']);

// Lee el nombre del producto desde la dirección de su página (la parte con palabras separadas por guiones).
// No descarga la página: el navegador no deja leer otro sitio desde la app.
export function parseProductLink(text) {
  const m = String(text || '').match(/https?:\/\/[^\s]+/);
  if (!m) return null;
  let url;
  try { url = new URL(m[0]); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const chainHit = CHAIN_HOSTS.find(([re]) => re.test(host));
  const segments = url.pathname.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return s; } })
    .filter((s) => s && !NOISE.has(s.toLowerCase()) && /[a-záéíóúñ]/i.test(s) && !/^[a-z]{0,3}\d{5,}$/i.test(s));
  if (!segments.length) return null;
  const best = segments.reduce((a, b) => (b.split(/[-_+]/).length > a.split(/[-_+]/).length ? b : a));
  const words = best.replace(/\.html?$/i, '').split(/[-_+\s]+/).filter((w) => w && !/^\d{6,}$/.test(w) && !/^(mlc|jm|up)$/i.test(w));
  if (words.length < 1 || !words.some((w) => /[a-záéíóúñ]{2,}/i.test(w))) return null;
  const lower = words.join(' ').toLowerCase();
  const name = lower.charAt(0).toUpperCase() + lower.slice(1);
  const out = { name, chain: chainHit ? chainHit[1] : null, url: url.origin + url.pathname };
  // Lider pone el código de barras al final de la dirección: /ip/Leche-Entera-1-L/00780291000725
  const lider = out.chain === 'Lider' && url.pathname.match(/\/ip\/[^/]+\/(\d{8,14})/);
  if (lider) out.gtin = normalizeBarcode(lider[1]);
  return out;
}

// Búsqueda de un producto en la página de cada tienda (se abre en el navegador o en la app de la tienda).
const SEARCH_URLS = {
  Jumbo: (q) => 'https://www.jumbo.cl/busqueda?ft=' + encodeURIComponent(q),
  'Santa Isabel': (q) => 'https://www.santaisabel.cl/busqueda?ft=' + encodeURIComponent(q),
  Lider: (q) => 'https://www.lider.cl/search?q=' + encodeURIComponent(q),
  Tottus: (q) => 'https://www.tottus.cl/tottus-cl/buscar?Ntt=' + encodeURIComponent(q),
  Unimarc: (q) => 'https://www.unimarc.cl/search?q=' + encodeURIComponent(q),
  'Mercado Libre': (q) => 'https://listado.mercadolibre.cl/' + slugify(q),
  // PedidosYa pide la dirección de entrega antes de buscar: se abre su página (o la app en el teléfono).
  'PedidosYa Market': () => 'https://www.pedidosya.cl/',
};
export function storeSearchUrl(chain, name) {
  const f = SEARCH_URLS[chain];
  const q = tokens(name).slice(0, 5).join(' ') || String(name || '');
  return f ? f(q) : null;
}
export function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// ---------- Tottus ----------
// Su búsqueda pública responde a otras páginas, así que la app puede leer nombre, foto y precios.
const clp = (v) => {
  const n = Number(String(Array.isArray(v) ? v[0] : v || '').replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
export function tottusProduct(r) {
  if (!r || !r.productId) return null;
  const prices = (r.prices || []).map((p) => ({ type: p.type, crossed: Boolean(p.crossed), value: clp(p.price) })).filter((p) => p.value);
  const live = prices.filter((p) => !p.crossed);
  const crossed = prices.filter((p) => p.crossed);
  const price = live.length ? Math.min(...live.map((p) => p.value)) : null;
  const list = crossed.length ? Math.max(...crossed.map((p) => p.value)) : null;
  return {
    id: String(r.productId), name: r.displayName || '', brand: r.brand || '', url: r.url || null,
    img: (r.mediaUrls || [])[0] || null, price, list: list && price && list > price ? list : null,
    format: r.measurements && r.measurements.format ? String(r.measurements.format) : '',
  };
}
export function itemFromTottus(t, overrides = {}) {
  const nice = String(t.name || '').trim();
  const section = overrides.section || guessSection(nice);
  return {
    name: nice,
    section,
    category: overrides.category || guessCategory(section),
    emoji: guessEmoji(nice, section),
    level: 3,
    min_level: 1,
    image_url: t.img || null,
    product_ref: 'tottus:' + t.id,
    note: t.url || null,
    meta: { links: { Tottus: { id: t.id, url: t.url, name: nice } } },
  };
}

// Enlaces y datos extra de cada producto (columna meta): { links: { Tienda: { url, id, name } }, every_days }
export function linkOf(item, chain) {
  return item && item.meta && item.meta.links ? item.meta.links[chain] || null : null;
}
export function withLink(item, chain, link) {
  const meta = { ...(item && item.meta ? item.meta : {}) };
  meta.links = { ...(meta.links || {}) };
  if (link) meta.links[chain] = link; else delete meta.links[chain];
  return meta;
}

// Qué tienda emitió una boleta, para guardar sus precios.
const RECEIPT_CHAINS = [
  [/santa\s*isabel/i, 'Santa Isabel'], [/jumbo/i, 'Jumbo'], [/l[ií]der|walmart/i, 'Lider'],
  [/tottus|falabella/i, 'Tottus'], [/unimarc|smu\b/i, 'Unimarc'], [/pedidos\s*ya/i, 'PedidosYa Market'],
  [/mercado\s*libre|mercadolibre/i, 'Mercado Libre'],
];
export function detectReceiptChain(text) {
  const head = String(text || '').slice(0, 1500);
  const hit = RECEIPT_CHAINS.find(([re]) => re.test(head));
  return hit ? hit[1] : null;
}

// ---------- Catálogo de Jumbo (catalog.json) ----------
// Las fotos se muestran desde el servidor de imágenes de Jumbo (no se copian). El tamaño va en la dirección
// como "-250-250"; se cambia para ver la foto ampliada.
export function imageAt(url, size = 250) {
  if (!url) return '';
  return String(url).replace(/-(\d{2,4})-(\d{2,4})\//, `-${size}-${size}/`);
}

// Referencia estable de un producto del catálogo: "jumbo:<slug>".
export const refOf = (p) => (p && p.slug ? 'jumbo:' + p.slug : null);
export function catalogBySlug(catalog, slug) {
  return (catalog || []).find((p) => p.slug === slug) || null;
}
export function catalogByRef(catalog, ref) {
  if (!ref || !String(ref).startsWith('jumbo:')) return null;
  return catalogBySlug(catalog, String(ref).slice(6));
}
// Slug de una dirección de producto de Jumbo: https://www.jumbo.cl/<slug>/p
export function jumboSlug(url) {
  const m = String(url || '').match(/jumbo\.cl\/([^/?#]+)\/p(?:[/?#]|$)/i);
  return m ? m[1].toLowerCase() : null;
}

// ---------- Coincidencia de nombres (boletas abreviadas) ----------
const STOP = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'sin', 'y', 'en', 'para', 'x', 'un', 'und', 'unid', 'pack']);
export function tokens(s) {
  return plain(s).replace(/[^a-z0-9ñ ]+/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t) && !/\d/.test(t) && t.length > 1);
}
// Qué parte de las palabras de la boleta aparece en el nombre del producto. Acepta abreviaturas
// ("ent" = "entera", "desc" = "descremada") cuando la abreviatura tiene 3 letras o más.
export function matchScore(receiptName, productName) {
  const a = tokens(receiptName);
  const b = tokens(productName);
  if (!a.length || !b.length) return 0;
  let hit = 0;
  for (const t of a) {
    if (b.some((w) => w === t || (t.length >= 3 && w.startsWith(t)) || (w.length >= 4 && t.startsWith(w)))) hit++;
  }
  return hit / a.length;
}
export function bestMatch(name, candidates, getName = (c) => c.name, min = 0.6) {
  let best = null;
  let score = 0;
  for (const c of candidates || []) {
    const s = matchScore(name, getName(c));
    if (s > score) { score = s; best = c; }
  }
  return score >= min ? { item: best, score } : null;
}

// ---------- Lectura de boletas, facturas y órdenes de compra ----------
const NOT_ITEM = /\b(sub ?total|total|iva|neto|vuelto|efectivo|tarjeta|debito|d[eé]bito|credito|cr[eé]dito|rut|boleta|factura|fecha|hora|caja|cajero|descuento|dcto|ahorr|gracias|direcci|sii|timbre|res\.? ?\d|items|art[ií]culos|cantidad|precio|despacho|env[ií]o|puntos|redcompra|transacci|autoriz|n[°º] ?\d|giro|comuna|tel[eé]fono|www\.|\.cl\b|cuotas|saldo|propina|redondeo|cupon|cup[oó]n)\b/i;
const PRICE_END = /\$?\s*-?\d{1,3}(?:[.,]\d{3})+\s*$|\$?\s*-?\d{3,6}\s*$/;
const QTY_ONLY = /^\s*(\d{1,3})\s*(?:un|u|und|unid)?\.?\s*[xX*]\s*\$?\s*[\d.,]+\s*$/;
const WEIGHT_ONLY = /^\s*\d+[.,]\d+\s*(?:kg|k)\s*[xX*]/i;

// Convierte el texto de una boleta en productos con su cantidad. Las líneas dudosas igual se muestran
// en la revisión, donde la persona corrige antes de agregar.
export function parseReceiptLoose(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out = [];
  let pending = null; // nombre sin precio que espera su línea de cantidad o precio
  const nice = (n) => {
    const t = n.replace(/^[\d\s.,:-]+(?=[a-záéíóúñ])/i, '').replace(/[\s$.,:*-]+$/, '').trim();
    const lower = t.toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  };
  const money = (t) => {
    const m = String(t || '').match(/\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d{3,6})\s*$/);
    return m ? Number(m[1].replace(/[.,]/g, '')) : null;
  };
  const afterX = (t) => money(String(t).split(/[xX*]/).pop());
  const push = (name, qty, price = null) => {
    const n = nice(name);
    if ((n.match(/[a-záéíóúñ]/gi) || []).length >= 3) out.push({ name: n, qty: Math.max(1, Math.min(99, qty || 1)), price: price && price > 0 ? price : null });
  };
  for (const raw of lines) {
    // Órdenes de compra en línea: "Leche Entera 1 L  Cantidad: 2  $2.200"
    const cant = raw.match(/^(.*?[a-záéíóúñ].*?)\s+cant(?:idad)?\.?:?\s*(\d{1,2})\b/i);
    if (cant) { pending = null; push(cant[1], Number(cant[2])); continue; }
    if (NOT_ITEM.test(raw)) { pending = null; continue; }
    const q = raw.match(QTY_ONLY);
    if (q) {
      if (pending) { push(pending, Number(q[1]), afterX(raw)); pending = null; }
      else if (out.length && !out[out.length - 1].qtySet) {
        const last = out[out.length - 1];
        last.qty = Number(q[1]); last.qtySet = true; last.price = afterX(raw) || last.price;
      }
      continue;
    }
    if (WEIGHT_ONLY.test(raw) || /^[$\s\d.,-]+$/.test(raw)) {
      if (pending) { push(pending, 1); pending = null; }
      continue;
    }
    // "DETERGENTE OMO 3L 3 X 8.990" o "2 LECHE COLUN 1L 2.200"
    const inline = raw.match(/^(.*[a-záéíóúñ].*?)\s+(\d{1,2})\s*[xX*]\s*\$?\s*[\d.,]+\s*$/i);
    if (inline) { pending = null; push(inline[1], Number(inline[2]), afterX(raw)); out[out.length - 1] && (out[out.length - 1].qtySet = true); continue; }
    if (PRICE_END.test(raw)) {
      const name = raw.replace(PRICE_END, '');
      const lead = name.match(/^(\d{1,2})\s+(?=[a-záéíóúñ])/i);
      const qty = lead ? Number(lead[1]) : 1;
      const total = money(raw);
      pending = null;
      push(lead ? name.slice(lead[0].length) : name, qty, total ? Math.round(total / qty) : null);
      continue;
    }
    pending = raw; // puede ser el nombre de un producto con su precio en la línea siguiente
  }
  return out.map(({ name, qty, price }) => ({ name, qty, price: price || null }));
}

// Boletas con código de barras (Jumbo, Santa Isabel, Tottus, Lider): cada producto trae su código,
// que permite encontrar el producto real con su foto. Si la boleta no trae códigos, se usa la lectura libre.
// Formatos vistos en boletas reales:
//   Jumbo / Santa Isabel:  "3 X $7.790"  y debajo  "7808749501146 PECHUGA DS PO 700 23.370"
//   Tottus:                "7790895001239 Agua Vitamin"  y debajo  "12 X 1170 C/U 14040"
//   Lider:                 "7801930007120"  y debajo  "2x2.000 SALCHICHA NA $ 4.000"
const CODE_LINE = /^(\d{8,14})\s+(.*?[a-záéíóúñ].*?)\s+\$?\s*(-?\d{1,3}(?:\.\d{3})+|-?\d{1,7})\s*$/i;
const CODE_NAME = /^(\d{8,14})\s+(.*?[a-záéíóúñ].*)$/i;
const CODE_ALONE = /^(\d{8,14})$/;
const QTY_LINE = /^(\d{1,3}(?:[.,]\d{1,3})?)\s*[xX]\s*\$?\s*(\d{1,3}(?:\.\d{3})+|\d{1,7})(?:\s*C\/U?)?(?:\s+(.*?))?(?:\s+\$?\s*(\d{1,3}(?:\.\d{3})+|\d{1,7}))?\s*$/i;
const DISCOUNT_LINE = /\b(tmp oferta|descuento|dcto|oferta|ahorro|desc\.)\b|-\s*\d/i;
const toInt = (t) => (t == null ? null : Number(String(t).replace(/[.\s$]/g, '')) || null);
function niceName(n) {
  const t = String(n || '').replace(/\s+/g, ' ').replace(/[\s$.,:*-]+$/, '').trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
export function parseReceiptText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const coded = lines.filter((l) => CODE_LINE.test(l) || CODE_NAME.test(l) || CODE_ALONE.test(l)).length;
  if (coded < 2) return parseReceiptLoose(text);
  const isCode = (l) => l && (CODE_LINE.test(l) || CODE_NAME.test(l) || CODE_ALONE.test(l));
  const out = [];
  let pendingQty = null;
  let pendingCode = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\d{14,}$/.test(l) || /^20\d{12}/.test(l)) continue; // folio o timbre
    if (pendingCode) {
      const m = l.match(/^(\d{1,3}(?:[.,]\d{1,3})?)\s*x\s*(\d{1,3}(?:\.\d{3})+|\d{1,7})\s+(.*?[a-záéíóúñ].*?)\s+\$?\s*(\d{1,3}(?:\.\d{3})+|\d{1,7})$/i);
      if (m) {
        out.push({ code: pendingCode, name: niceName(m[3]), qty: Number(m[1].replace(',', '.')), price: toInt(m[2]) });
        pendingCode = null;
        continue;
      }
      pendingCode = null;
    }
    const q = l.match(QTY_LINE);
    if (q && !isCode(l)) {
      const qty = Number(q[1].replace(',', '.'));
      const unit = toInt(q[2]);
      const after = /c\/u?/i.test(l) || !isCode(lines[i + 1]);
      if (after && out.length && !out[out.length - 1].qtySet) {
        Object.assign(out[out.length - 1], { qty, price: unit, qtySet: true });
      } else pendingQty = { qty, price: unit };
      continue;
    }
    if (CODE_ALONE.test(l)) { pendingCode = l; continue; }
    const m = l.match(CODE_LINE) || l.match(CODE_NAME);
    if (m) {
      const total = m[3] !== undefined ? toInt(m[3]) : null;
      const item = { code: m[1], name: niceName(m[2]), qty: 1, price: total };
      if (pendingQty) { Object.assign(item, pendingQty, { qtySet: true }); pendingQty = null; }
      if ((item.name.match(/[a-záéíóúñ]/gi) || []).length >= 2) out.push(item);
      continue;
    }
    if (DISCOUNT_LINE.test(l)) continue;
  }
  return out.map(({ code, name, qty, price }) => {
    const weighed = qty > 0 && qty < 1 || !Number.isInteger(qty);
    return { code, name, qty: weighed ? 1 : Math.max(1, Math.min(99, qty || 1)), price: weighed && price ? Math.round(price * qty) : price || null, weighed };
  });
}

// Sección y pasillo de la app a partir de las categorías de Jumbo.
export function sectionFromJumbo(cat, name) {
  // Se prueba desde la categoría más específica hacia la más general ("Lácteos, Huevos y Congelados > Leches").
  const levels = String(cat || '').split('>').map((x) => x.trim()).filter(Boolean).reverse();
  for (const level of levels) {
    const hit = sectionFromLevel(plain(level), plain(name));
    if (hit) return hit;
  }
  const section = guessSection(name);
  return { section, category: guessCategory(section) };
}

function sectionFromLevel(c, n) {
  if (/congelad|helado/.test(c) || /congelad/.test(n)) return { section: 'Congelador', category: /carne|pollo|pescado/.test(c) ? 'Carnes' : 'Congelados' };
  if (/frutas y verduras/.test(c)) return { section: 'Frutas y verduras', category: 'Frutas y verduras' };
  if (/lacteos|huevos|quesos|yoghurt|leche/.test(c)) return { section: 'Refrigerador', category: 'Lácteos y huevos' };
  if (/carnes|pescados|fiambre|embutid|jamon/.test(c)) return { section: 'Refrigerador', category: 'Carnes' };
  if (/limpieza|aseo|hogar|cocina y mesa|bolsas/.test(c)) return { section: 'Aseo', category: 'Limpieza' };
  if (/perfumeria|cuidado personal|higiene|farmacia|bebe/.test(c)) return { section: 'Baño', category: 'Higiene personal' };
  if (/mascota/.test(c)) return { section: 'Mascotas', category: 'Mascotas' };
  if (/bebidas|aguas|licores|jugos/.test(c)) return { section: 'Despensa', category: 'Bebidas' };
  if (/panaderia|pasteleria|pan de molde/.test(c)) return { section: 'Despensa', category: 'Panadería' };
  if (/desayuno|cafe|te |cereales|mermelada/.test(c + ' ')) return { section: 'Despensa', category: 'Desayuno' };
  if (/despensa|abarrotes|conservas|pastas|arroz/.test(c)) return { section: 'Despensa', category: 'Abarrotes' };
  return null;
}

// Producto de la despensa a partir de un producto de Jumbo (del catálogo o de la búsqueda en vivo).
export function itemFromJumbo(p, overrides = {}) {
  const sc = p.section ? { section: p.section, category: p.category || guessCategory(p.section) } : sectionFromJumbo(p.cat || '', p.name);
  return {
    name: p.name,
    section: sc.section,
    category: sc.category,
    emoji: guessEmoji(p.name, sc.section),
    level: 3,
    min_level: 1,
    manual_list: false,
    image_url: p.img ? imageAt(p.img, 250) : null,
    product_ref: refOf(p),
    note: p.slug ? `https://www.jumbo.cl/${p.slug}/p` : null,
    ...overrides,
  };
}

// ---------- Historial de compras y predicción ----------
// Cada producto guarda en "history" sus últimas compras y las veces que se agotó:
// [{ t: 'buy', at: ISO, qty }, { t: 'out', at: ISO }]. Con eso se estima cuándo se acaba.
const DAY = 86400000;
const MAX_EVENTS = 16;

export function withEvents(item, patch, now = new Date().toISOString(), boughtQty = undefined) {
  const history = Array.isArray(item && item.history) ? item.history.slice() : [];
  const before = Number(item ? item.level : 3);
  const after = patch.level === undefined ? before : Number(patch.level);
  const qtyZero = patch.quantity !== undefined && Number(patch.quantity) === 0 && Number(item && item.quantity) > 0;
  let changed = false;
  if (boughtQty !== undefined) {
    history.push({ t: 'buy', at: now, qty: hasNumber(boughtQty) && Number(boughtQty) > 0 ? Number(boughtQty) : 1 });
    changed = true;
  } else if (after === 3 && before <= 1) {
    history.push({ t: 'buy', at: now, qty: 1 });
    changed = true;
  }
  if ((after === 0 && before > 0) || qtyZero) {
    history.push({ t: 'out', at: now });
    changed = true;
  }
  if (!changed) return patch;
  return { ...patch, history: history.slice(-MAX_EVENTS) };
}

// Fecha estimada en que se acaba: última compra + intervalo típico entre compras
// (o, con una sola compra, lo que duró hasta agotarse). Devuelve null si falta historia.
export function predictRunOut(item, now = new Date()) {
  const ev = (Array.isArray(item && item.history) ? item.history : [])
    .map((e) => ({ t: e.t, at: Date.parse(e.at) })).filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  const buys = ev.filter((e) => e.t === 'buy').map((e) => e.at);
  if (!buys.length) return null;
  const last = buys[buys.length - 1];
  if (ev.some((e) => e.t === 'out' && e.at > last)) return null; // ya se acabó después de la última compra
  // Cuánto duró cada compra anterior hasta agotarse (lo más fiel al consumo real).
  const lasted = [];
  for (let i = 0; i < buys.length - 1; i++) {
    const out = ev.find((e) => e.t === 'out' && e.at > buys[i] && e.at <= buys[i + 1]);
    if (out && out.at - buys[i] >= DAY / 2) lasted.push(out.at - buys[i]);
  }
  // Si no hay ciclos completos, se usa el tiempo entre compras.
  const gaps = [];
  for (let i = 1; i < buys.length; i++) if (buys[i] - buys[i - 1] >= DAY / 2) gaps.push(buys[i] - buys[i - 1]);
  const use = (lasted.length ? lasted : gaps).slice(-5);
  if (!use.length) return null;
  const interval = use.reduce((a, b) => a + b, 0) / use.length;
  const date = new Date(last + interval);
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  return { date: date.toISOString().slice(0, 10), daysLeft: Math.round((date.getTime() - nowMs) / DAY), everyDays: Math.round(interval / DAY), basis: use.length };
}

// ---------- Vencimientos ----------
export function daysUntil(dateStr, now = new Date()) {
  if (!dateStr) return null;
  const d = Date.parse(String(dateStr).slice(0, 10) + 'T12:00:00');
  if (!Number.isFinite(d)) return null;
  const today = new Date(now instanceof Date ? now : new Date(now));
  const t = Date.parse(today.toISOString().slice(0, 10) + 'T12:00:00');
  return Math.round((d - t) / DAY);
}
export function expiryStatus(item, now = new Date()) {
  const d = daysUntil(item && item.expires_on, now);
  if (d === null || Number(item.level) === 0) return null;
  if (d < 0) return { kind: 'vencido', days: d, label: d === -1 ? 'Venció ayer' : `Venció hace ${-d} días` };
  if (d === 0) return { kind: 'hoy', days: 0, label: 'Vence hoy' };
  if (d <= 3) return { kind: 'pronto', days: d, label: d === 1 ? 'Vence mañana' : `Vence en ${d} días` };
  if (d <= 7) return { kind: 'semana', days: d, label: `Vence en ${d} días` };
  return null;
}

// ---------- Historial de precios ----------
export function appendPriceHistory(history, price, regular, at = new Date().toISOString()) {
  const list = Array.isArray(history) ? history.slice() : [];
  if (price === null || price === undefined || price === '') return list;
  const p = Math.round(Number(price));
  const r = regular === null || regular === undefined || regular === '' ? null : Math.round(Number(regular));
  const last = list[list.length - 1];
  const sameDay = last && String(last.at).slice(0, 10) === String(at).slice(0, 10);
  if (last && last.price === p && last.regular === r) return list;
  if (sameDay) list[list.length - 1] = { at, price: p, regular: r };
  else list.push({ at, price: p, regular: r });
  return list.slice(-40);
}
export function priceStats(history) {
  const list = (Array.isArray(history) ? history : []).filter((h) => hasNumber(h.price));
  if (!list.length) return null;
  const prices = list.map((h) => Number(h.price));
  return {
    min: Math.min(...prices),
    max: Math.max(...prices),
    avg: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
    count: list.length,
    since: String(list[0].at).slice(0, 10),
  };
}
// El precio actual es el más bajo que se ha visto (con al menos 3 registros).
export function isLowestSeen(p) {
  const st = priceStats(p && p.history);
  return !!(st && st.count >= 3 && Number(p.price) <= st.min && st.max > st.min);
}

// ---------- Recetas ----------
// Recetas caseras simples. "needs" son palabras que deben estar en el nombre de algún producto con stock.
export const RECIPES = [
  { name: 'Tallarines con salsa de tomate', needs: ['fideo|spaghetti|tallarin|pasta', 'salsa de tomate|pomarola|tomate'], extra: ['queso'], steps: 'Cuece los fideos en agua con sal. Calienta la salsa con un poco de aceite y orégano, mezcla y sirve con queso rallado.' },
  { name: 'Arroz graneado', needs: ['arroz', 'aceite'], extra: ['ajo', 'zanahoria'], steps: 'Sofríe el arroz en aceite 2 minutos, agrega el doble de agua hirviendo con sal, tapa y cocina 15 minutos a fuego bajo.' },
  { name: 'Huevos revueltos con tostadas', needs: ['huevo', 'pan'], extra: ['mantequilla', 'leche'], steps: 'Bate los huevos con sal y un chorrito de leche. Cocina a fuego bajo revolviendo y sirve con pan tostado.' },
  { name: 'Lentejas guisadas', needs: ['lenteja', 'cebolla'], extra: ['zanahoria', 'arroz', 'zapallo', 'ajo'], steps: 'Sofríe cebolla y zanahoria, agrega las lentejas remojadas y agua. Cocina 40 minutos y sirve con arroz.' },
  { name: 'Porotos con riendas', needs: ['poroto', 'fideo|spaghetti|tallarin'], extra: ['zapallo', 'cebolla'], steps: 'Cocina los porotos remojados con zapallo y sofrito de cebolla. Al final agrega fideos largos quebrados.' },
  { name: 'Panqueques', needs: ['harina', 'huevo', 'leche'], extra: ['manjar', 'mermelada'], steps: 'Mezcla 1 taza de harina, 2 huevos y 1,5 tazas de leche. Cocina capas finas en sartén y rellena con manjar.' },
  { name: 'Ensalada chilena', needs: ['tomate', 'cebolla'], extra: ['aceite', 'cilantro'], steps: 'Corta tomate y cebolla en pluma (pasa la cebolla por agua), aliña con aceite, sal y cilantro.' },
  { name: 'Puré con huevo frito', needs: ['papa', 'huevo'], extra: ['leche', 'mantequilla'], steps: 'Cuece las papas, muélelas con leche, mantequilla y sal. Sirve con huevo frito.' },
  { name: 'Pollo al horno con papas', needs: ['pollo', 'papa'], extra: ['ajo', 'aceite', 'oregano'], steps: 'Adoba el pollo con ajo, sal y aceite. Hornea 50 minutos a 200 °C junto a papas en cubos.' },
  { name: 'Charquicán', needs: ['papa', 'zapallo', 'carne|vacuno|molida'], extra: ['choclo', 'arveja', 'cebolla'], steps: 'Sofríe cebolla y carne, agrega papas y zapallo en cubos con agua. Cocina y muele grueso; suma choclo y arvejas.' },
  { name: 'Omelette de queso', needs: ['huevo', 'queso'], extra: ['jamon', 'tomate'], steps: 'Bate los huevos, viértelos en sartén caliente, agrega queso y dobla cuando cuaje.' },
  { name: 'Sándwich de atún', needs: ['atun', 'pan'], extra: ['mayonesa', 'tomate', 'lechuga'], steps: 'Mezcla el atún escurrido con mayonesa y limón, arma el sándwich con tomate y lechuga.' },
  { name: 'Avena con fruta', needs: ['avena', 'leche'], extra: ['platano', 'manzana', 'miel'], steps: 'Cocina la avena en leche 5 minutos. Sirve con fruta picada y miel.' },
  { name: 'Arroz con pollo', needs: ['arroz', 'pollo'], extra: ['arveja', 'zanahoria', 'cebolla'], steps: 'Dora el pollo en trozos, sofríe cebolla, agrega arroz, verduras y caldo. Cocina tapado 20 minutos.' },
  { name: 'Quesadillas', needs: ['tortilla', 'queso'], extra: ['jamon', 'palta'], steps: 'Rellena las tortillas con queso y jamón, dóralas en sartén por ambos lados.' },
  { name: 'Salteado de verduras con arroz', needs: ['arroz', 'zanahoria|zapallo italiano|brocoli|pimenton'], extra: ['salsa de soya', 'ajo'], steps: 'Saltea las verduras en trozos con ajo y aceite a fuego alto, agrega salsa de soya y sirve sobre arroz.' },
  { name: 'Garbanzos guisados', needs: ['garbanzo', 'cebolla'], extra: ['zanahoria', 'comino', 'aji color'], steps: 'Sofríe cebolla con ají de color y comino, agrega los garbanzos cocidos y caldo. Cocina 15 minutos.' },
  { name: 'Leche con cereal', needs: ['leche', 'cereal|zucaritas|avena'], extra: ['platano'], steps: 'Sirve el cereal con leche fría y fruta picada.' },
  { name: 'Queque de vainilla', needs: ['harina', 'huevo', 'azucar', 'mantequilla|aceite'], extra: ['polvos de hornear', 'leche'], steps: 'Bate 3 huevos con 1 taza de azúcar, suma 2 tazas de harina con polvos de hornear, ½ taza de aceite y leche. Hornea 40 minutos a 180 °C.' },
  { name: 'Sopa de verduras', needs: ['zanahoria|zapallo|papa', 'cebolla'], extra: ['caldo', 'fideo'], steps: 'Sofríe cebolla, agrega verduras en cubos y agua o caldo. Cocina 25 minutos; puedes sumar fideos finos.' },
];

function hasStock(item) {
  return Number(item.level) > 0 || (hasNumber(item.quantity) && Number(item.quantity) > 0);
}
// Recetas ordenadas por cuántos ingredientes faltan (primero las que se pueden hacer ya).
export function matchRecipes(items, recipes = RECIPES) {
  const stock = (items || []).filter(hasStock).map((i) => plain(i.name));
  const has = (alts) => alts.split('|').some((w) => stock.some((n) => n.includes(plain(w))));
  return recipes.map((r) => {
    const missing = r.needs.filter((n) => !has(n)).map((n) => n.split('|')[0]);
    const extras = (r.extra || []).filter((n) => has(n));
    return { ...r, missing, extras, ready: missing.length === 0 };
  }).sort((a, b) => a.missing.length - b.missing.length || b.extras.length - a.extras.length);
}

// ---------- Resumen semanal ----------
export function weeklySummary(items, prices = [], activeChains = [], now = new Date()) {
  const t = (now instanceof Date ? now : new Date(now)).getTime();
  const since = t - 7 * DAY;
  const bought = [];
  const ranOut = [];
  for (const it of items || []) {
    for (const e of it.history || []) {
      const at = Date.parse(e.at);
      if (!(at >= since && at <= t + DAY)) continue;
      if (e.t === 'buy') bought.push({ item: it, qty: e.qty || 1, at: e.at });
      if (e.t === 'out') ranOut.push({ item: it, at: e.at });
    }
  }
  let spend = 0;
  let priced = 0;
  for (const b of bought) {
    const best = bestPrice(prices, b.item.id, activeChains);
    if (best) { spend += best.price * (b.qty || 1); priced++; }
  }
  const expiring = (items || []).map((i) => ({ item: i, st: expiryStatus(i, now) })).filter((x) => x.st).sort((a, b) => a.st.days - b.st.days);
  const soon = (items || []).map((i) => ({ item: i, p: predictRunOut(i, now) }))
    .filter((x) => x.p && x.p.daysLeft <= 7 && hasStock(x.item)).sort((a, b) => a.p.daysLeft - b.p.daysLeft);
  return { bought, ranOut, spend, priced, expiring, soon };
}

export function summaryText(sum, householdName = 'la casa') {
  const lines = [`Resumen semanal de ${householdName}`];
  if (sum.bought.length) lines.push(`Comprado: ${[...new Set(sum.bought.map((b) => b.item.name))].join(', ')}`);
  if (sum.ranOut.length) lines.push(`Se acabó: ${[...new Set(sum.ranOut.map((b) => b.item.name))].join(', ')}`);
  if (sum.expiring.length) lines.push(`Vence pronto: ${sum.expiring.map((x) => `${x.item.name} (${x.st.label.toLowerCase()})`).join(', ')}`);
  if (sum.soon.length) lines.push(`Se acabaría esta semana: ${sum.soon.map((x) => x.item.name).join(', ')}`);
  if (sum.priced) lines.push(`Gasto estimado: ${formatCLP(sum.spend)} (${sum.priced} compras con precio)`);
  if (lines.length === 1) lines.push('Sin movimientos registrados esta semana.');
  return lines.join('\n');
}

// ---------- Códigos de barras ----------
export function normalizeBarcode(code) {
  const d = String(code || '').replace(/\D/g, '');
  return d.length >= 8 && d.length <= 14 ? d.replace(/^0+(?=\d{12,13}$)/, '') : null;
}
export function catalogByBarcode(catalog, code) {
  const c = normalizeBarcode(code);
  if (!c) return null;
  return (catalog || []).find((p) => p.gtin && normalizeBarcode(p.gtin) === c) || null;
}

// ---------- Presentación del producto ----------
// Formato (tamaño o peso) para mostrar bajo el nombre: el guardado o el que trae el nombre.
const FMT_RE = /(\d+(?:[.,]\d+)?\s?(?:x\s?\d+(?:[.,]\d+)?\s?)?(?:kg|g|gr|grs|mg|ml|cc|l|lt|lts|un|und|unid|unidades|m|mts|rollos|hojas)\.?)(?=\s|$|,)/i;
export function formatOf(item) {
  const m = item && item.meta;
  if (m && m.fmt) return String(m.fmt);
  const x = String((item && item.name) || '').match(FMT_RE);
  return x ? x[1].replace(/\s+/g, ' ') : '';
}
// Nombre sin el formato, para no repetirlo en la línea de abajo.
export function shortName(item) {
  const n = String((item && item.name) || '');
  const f = formatOf(item);
  if (!f) return n;
  const i = n.toLowerCase().lastIndexOf(f.toLowerCase());
  const cut = i > 0 ? (n.slice(0, i) + n.slice(i + f.length)).replace(/\s{2,}/g, ' ').trim() : n;
  return cut || n;
}
// "x12" si se lleva la cantidad; si no, el nivel (Lleno, Medio, Poco, Agotado).
export function qtyLabel(item) {
  if (hasNumber(item.quantity)) return 'x' + Number(item.quantity) + (item.unit && !/^un/i.test(item.unit) ? ' ' + item.unit : '');
  const l = LEVELS.find((x) => x.value === Number(item.level));
  return l ? l.label : '';
}
// Fotos del producto: la galería guardada o la foto principal.
export function imagesOf(item) {
  const list = (item && item.meta && Array.isArray(item.meta.images) ? item.meta.images : []).filter(Boolean);
  return [...new Set([item && item.image_url].concat(list).filter(Boolean))];
}
// Producto de "Lo que compras" (mine.json) a producto de la despensa.
export function itemFromMine(p, overrides = {}) {
  const meta = { images: p.imgs || [], fmt: p.fmt || '', brand: p.brand || '' };
  if (p.src === 'Tottus' && p.ref) meta.links = { Tottus: { id: p.ref.slice(7), url: p.url, name: p.name } };
  else if (p.src === 'Jumbo' && p.url) meta.links = { Jumbo: { url: p.url } };
  const section = p.section || guessSection(p.name);
  return {
    name: p.name,
    section,
    category: p.category || guessCategory(section),
    emoji: guessEmoji(p.name, section),
    level: 3,
    min_level: 1,
    manual_list: false,
    image_url: p.img || null,
    product_ref: p.ref || null,
    barcode: p.ean && !/^2\d{12}$/.test(p.ean) ? p.ean : null,
    note: p.url || null,
    meta,
    ...overrides,
  };
}

// ---------- Búsqueda por foto ----------
// Calidad de una foto en escala de grises (0-255): brillo medio, contraste (p95 - p5)
// y nitidez (varianza del laplaciano). Sirve para decir por qué no se pudo leer.
export function imageQuality(gray, w, h) {
  const n = w * h;
  if (!n) return { brightness: 0, contrast: 0, sharpness: 0, verdict: 'dark' };
  const hist = new Array(256).fill(0);
  let sum = 0;
  for (let i = 0; i < n; i++) { hist[gray[i]]++; sum += gray[i]; }
  const pct = (p) => { let acc = 0; const lim = n * p; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= lim) return v; } return 255; };
  const brightness = sum / n;
  const contrast = pct(0.95) - pct(0.05);
  let s = 0, s2 = 0, m = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
      s += lap; s2 += lap * lap; m++;
    }
  }
  const sharpness = m ? s2 / m - (s / m) ** 2 : 0;
  let verdict = 'ok';
  if (brightness < 55) verdict = 'dark';
  else if (brightness > 225 && contrast < 40) verdict = 'bright';
  else if (sharpness < 60) verdict = 'blurry';
  else if (contrast < 35) verdict = 'flat';
  return { brightness, contrast, sharpness, verdict };
}

// Estira el contraste entre los percentiles 2 y 98: aclara fotos oscuras y apagadas.
export function enhanceGray(gray) {
  const n = gray.length;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < n; i++) hist[gray[i]]++;
  const pct = (p) => { let acc = 0; const lim = n * p; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= lim) return v; } return 255; };
  const lo = pct(0.02);
  const hi = Math.max(lo + 1, pct(0.98));
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) out[i] = ((gray[i] - lo) * 255) / (hi - lo);
  return out;
}

// Umbral de Otsu: blanco y negro para envases con poco contraste.
export function otsuThreshold(gray) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sumAll = 0;
  for (let v = 0; v < 256; v++) sumAll += v * hist[v];
  let wB = 0, sumB = 0, best = 0, t = 127;
  for (let v = 0; v < 256; v++) {
    wB += hist[v];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += v * hist[v];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = v; }
  }
  return t;
}

// Palabras de envase que no ayudan a buscar.
const PACK_WORDS = new Set(['contenido', 'neto', 'ingredientes', 'informacion', 'nutricional', 'porcion', 'porciones',
  'energia', 'kcal', 'proteinas', 'grasas', 'carbohidratos', 'sodio', 'azucares', 'total', 'elaborado', 'producto',
  'chile', 'fecha', 'vencimiento', 'lote', 'consumir', 'antes', 'conservar', 'lugar', 'fresco', 'seco', 'alto',
  'calorias', 'saturadas', 'importado', 'distribuido', 'www', 'com', 'gramos', 'litro', 'litros', 'aprox']);

// De las palabras que leyó el OCR, se queda con las legibles (confianza >= 60) y útiles.
export function ocrKeywords(words) {
  const out = [];
  for (const w of words || []) {
    if ((w.confidence ?? 100) < 60) continue;
    for (const t of tokens(w.text)) {
      if (t.length < 3 || PACK_WORDS.has(t) || !/[aeiou]/.test(t)) continue;
      if (!out.includes(t)) out.push(t);
    }
  }
  return out;
}

// Busca entre los productos propios los que comparten más palabras con la foto.
export function matchPhoto(keywords, products, getName = (p) => [p.name, p.brand].filter(Boolean).join(' '), max = 5) {
  if (!keywords.length) return [];
  const scored = [];
  for (const p of products || []) {
    const toks = tokens(getName(p));
    if (!toks.length) continue;
    let hit = 0;
    for (const k of keywords) {
      if (toks.some((w) => w === k || (k.length >= 4 && (w.startsWith(k) || k.startsWith(w)) && w.length >= 4))) hit++;
    }
    if (!hit) continue;
    const score = hit / Math.min(toks.length, keywords.length);
    if (hit >= 2 || score >= 0.6) scored.push({ p, hit, score });
  }
  return scored.sort((a, b) => b.hit - a.hit || b.score - a.score).slice(0, max).map((x) => x.p);
}

// Texto para la búsqueda en tiendas: las palabras más largas, hasta tres.
export function photoQuery(keywords) {
  return [...keywords].sort((a, b) => b.length - a.length).slice(0, 3).join(' ');
}

// Suaviza el ruido de una foto oscura (promedio 3x3) antes de estirar el contraste,
// para que el grano no se convierta en letras falsas.
export function smoothGray(gray, w, h) {
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += gray[yy * w + xx]; n++;
        }
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

// =====================================================================
// v8: pasillos, productos genéricos, unidades, voz, tiendas nuevas,
// información nutricional como imagen, boletas por revisar y gastos.
// =====================================================================

// ---------- Pasillos (tipo de producto, como en el supermercado) ----------
export const AISLES = [
  { name: 'Frutas y verduras', emoji: '🥦' }, { name: 'Panadería', emoji: '🍞' },
  { name: 'Carnes', emoji: '🥩' }, { name: 'Pescados y mariscos', emoji: '🐟' },
  { name: 'Lácteos y huevos', emoji: '🥛' }, { name: 'Fiambres y quesos', emoji: '🧀' },
  { name: 'Congelados', emoji: '❄️' }, { name: 'Abarrotes', emoji: '🍚' },
  { name: 'Condimentos y salsas', emoji: '🧂' }, { name: 'Desayuno', emoji: '☕' },
  { name: 'Frutos secos y semillas', emoji: '🥜' }, { name: 'Snacks y dulces', emoji: '🍫' },
  { name: 'Bebidas', emoji: '🧃' }, { name: 'Licores', emoji: '🍷' },
  { name: 'Limpieza', emoji: '🧼' }, { name: 'Higiene personal', emoji: '🧴' },
  { name: 'Bebés', emoji: '🍼' }, { name: 'Mascotas', emoji: '🐾' },
  { name: 'Ferretería y hogar', emoji: '🔧' }, { name: 'Otros', emoji: '📦' },
];
const AISLE_HINTS = [
  [/pañal|toallita.*beb|f[oó]rmula infantil|papilla|beb[eé]/, 'Bebés'],
  [/perro|gato|mascota|arena sanitaria|pellet/, 'Mascotas'],
  [/ampolleta|pila|bater[ií]a|cinta|pegamento|tornillo|herramienta|alargador|vela|f[oó]sforo|encendedor/, 'Ferretería y hogar'],
  [/detergente|suavizante|lavaloza|cloro|limpia|desinfect|esponja|bolsa.*basura|quitagrasa|toalla de papel|toalla nova|aluminio|film|virutex|mopa|escoba|guante/, 'Limpieza'],
  [/papel higi|confort|shampoo|champ|acondicionador|jab[oó]n|pasta dental|pasta de dientes|cepillo de dientes|desodorante|hilo dental|pa[nñ]uelo|afeitar|toallas? (higi|h[uú]med)|crema corporal|protector solar|enjuague/, 'Higiene personal'],
  [/vino|cerveza|pisco|ron\b|whisky|vodka|gin\b|espumante|licor/, 'Licores'],
  [/helado|congelad|hamburguesa|nugget|papas? pre ?frita/, 'Congelados'],
  [/jam[oó]n|salame|queso|quesillo|mortadela|pavo laminado|longaniza|salchicha|vienesa|chorizo/, 'Fiambres y quesos'],
  [/leche|yogur|mantequilla|margarina|crema|huevo|manjar|kefir|postre l[aá]cteo/, 'Lácteos y huevos'],
  [/salm[oó]n|at[uú]n|merluza|reineta|tilapia|camar[oó]n|calamar|chorito|ostion|pescado|mariscos?|jurel|sardina|bacalao/, 'Pescados y mariscos'],
  [/pollo|pechuga|trutro|carne|vacuno|cerdo|lomo|posta|molida|filete|costilla|pavo\b|cordero|bistec|asiento|sobrecostilla/, 'Carnes'],
  [/\bpan\b|marraqueta|hallulla|baguette|pan de molde|tortilla|pita|queque/, 'Panadería'],
  [/nuez|nueces|almendra|man[ií]\b|caj[uú]|pistacho|avellana|ch[ií]a|linaza|semilla|maravilla|frutos secos|mix de/, 'Frutos secos y semillas'],
  [/pasta de tomate|salsa de tomate|pur[eé] de tomate|tomates? en lata|tomates? triturad|tomates? pelad|conserva|en lata/, 'Abarrotes'],
  [/pl[aá]tano|manzana|naranja|mandarina|lim[oó]n|palta|pera\b|uva|frutilla|ar[aá]ndano|frambuesa|kiwi|pi[nñ]a|mango|durazno|nectar[ií]n|ciruela|mel[oó]n|sand[ií]a|cereza|damasco|higo|tomate|papa\b|papas\b|camote|cebolla|ajo\b|lechuga|escarola|zanahoria|piment[oó]n|pepino|zapallo|br[oó]coli|coliflor|espinaca|repollo|choclo|champi[nñ][oó]n|apio|betarraga|esp[aá]rrago|berenjena|poroto verde|r[uú]cula|kale|rabanito|hinojo|perejil|cilantro|albahaca|fruta|verdura/, 'Frutas y verduras'],
  [/caf[eé]|t[eé]\b|cereal|avena|granola|mermelada|miel|cacao|chocolate en polvo|leche en polvo/, 'Desayuno'],
  [/galleta|chocolate|dulce|caramelo|papas fritas|snack|ramitas|gomita|barra de cereal|barrita|alfajor|chicle/, 'Snacks y dulces'],
  [/agua|bebida|jugo|n[eé]ctar|gaseosa|isot[oó]nica|energ[eé]tica|coca/, 'Bebidas'],
  [/sal\b|pimienta|or[eé]gano|comino|merk[eé]n|mayonesa|ketchup|mostaza|salsa|vinagre|aceto|aliño|caldo|condimento|ají|aji\b|curry|paprika/, 'Condimentos y salsas'],
  [/arroz|fideo|pasta|tallar|spaghetti|harina|az[uú]car|aceite|lenteja|garbanzo|poroto|conserva|at[uú]n en lata|pur[eé]|polenta|sémola|quinoa/, 'Abarrotes'],
];
const SECTION_TO_AISLE = {
  'Refrigerador': 'Lácteos y huevos', 'Congelador': 'Congelados', 'Frutas y verduras': 'Frutas y verduras',
  'Aseo': 'Limpieza', 'Baño': 'Higiene personal', 'Mascotas': 'Mascotas', 'Despensa': 'Abarrotes',
};
// Pasillo de un producto: el que ya tiene si es uno de los pasillos, o el que sugiere su nombre.
export function aisleOf(item) {
  const cur = item && item.category;
  if (cur && AISLES.some((a) => a.name === cur) && cur !== 'Otros' && cur !== 'Abarrotes') return cur;
  const n = String((item && item.name) || '').toLowerCase();
  for (const [re, aisle] of AISLE_HINTS) if (re.test(n)) return aisle;
  if (cur && AISLES.some((a) => a.name === cur)) return cur;
  return SECTION_TO_AISLE[item && item.section] || 'Otros';
}
export function groupByAisle(items) {
  const groups = AISLES.map((a) => ({ aisle: a, list: [] }));
  for (const it of items) {
    const a = aisleOf(it);
    (groups.find((g) => g.aisle.name === a) || groups[groups.length - 1]).list.push(it);
  }
  return groups.filter((g) => g.list.length);
}

// ---------- Productos genéricos (sin marca) ----------
// Valores por 100 g de USDA FoodData Central (fdc.nal.usda.gov), registro indicado en cada uno.
// Orden: [nombre, pasillo, sección, emoji, registro, kcal, proteínas, grasas, saturadas, carbohidratos, azúcares, fibra, sodio mg]
const G = [
  ['Manzana', 'Frutas y verduras', 'Frutas y verduras', '🍎', 1750340, 58.2, 0.15, 0.16, null, 15.7, 13.3, 2.08, 1.01],
  ['Plátano', 'Frutas y verduras', 'Frutas y verduras', '🍌', 1105314, 97, 0.74, 0.29, null, 23, null, 1.7, 0],
  ['Naranja', 'Frutas y verduras', 'Frutas y verduras', '🍊', 746771, 47, 0.91, 0.15, null, 11.8, null, 2, 9],
  ['Mandarina', 'Frutas y verduras', 'Frutas y verduras', '🍊', 2710832, 55.6, 1.04, 0.46, null, 13.4, null, 1.33, 0],
  ['Palta', 'Frutas y verduras', 'Frutas y verduras', '🥑', 2710824, 206, 1.81, 20.3, 4.15, 8.32, null, null, 0],
  ['Pera', 'Frutas y verduras', 'Frutas y verduras', '🍐', 746773, 57, 0.38, 0.16, null, 15.1, null, 3.1, 7],
  ['Uva verde', 'Frutas y verduras', 'Frutas y verduras', '🍇', 2346413, 71.9, 0.9, 0.23, null, 18.6, null, null, 3.17],
  ['Uva roja', 'Frutas y verduras', 'Frutas y verduras', '🍇', 2346412, 77.2, 0.91, 0.16, null, 20.2, null, null, 7],
  ['Frutilla', 'Frutas y verduras', 'Frutas y verduras', '🍓', 2346409, 32.7, 0.64, 0.22, null, 7.96, null, null, 0],
  ['Arándano', 'Frutas y verduras', 'Frutas y verduras', '🫐', 2346411, 57.4, 0.7, 0.31, null, 14.6, null, null, 0],
  ['Frambuesa', 'Frutas y verduras', 'Frutas y verduras', '🍓', 2346410, 51.4, 1.01, 0.19, null, 12.9, null, null, 0],
  ['Kiwi', 'Frutas y verduras', 'Frutas y verduras', '🥝', 2710831, 58.5, 1.01, 0.64, null, 13.8, null, 2.13, 2.28],
  ['Piña', 'Frutas y verduras', 'Frutas y verduras', '🍍', 2346398, 54, 0.46, 0.21, null, 14.1, null, 0.94, 0],
  ['Mango', 'Frutas y verduras', 'Frutas y verduras', '🥭', 2710833, 61.6, 0.56, 0.57, null, 15.3, null, 1.75, 0],
  ['Durazno', 'Frutas y verduras', 'Frutas y verduras', '🍑', 325430, 42, 0.91, 0.27, null, 10.1, null, 1.5, 13],
  ['Nectarín', 'Frutas y verduras', 'Frutas y verduras', '🍑', 327357, 39, 1.06, 0.28, 0, 9.18, null, 1.5, 13],
  ['Ciruela', 'Frutas y verduras', 'Frutas y verduras', '🟣', 2710837, 52.7, 0.58, 0.28, null, 13.5, null, 1.35, 0],
  ['Melón calameño', 'Frutas y verduras', 'Frutas y verduras', '🍈', 2710816, 32.9, 0.53, 0.22, null, 8.15, null, null, 21.2],
  ['Sandía', 'Frutas y verduras', 'Frutas y verduras', '🍉', null],
  ['Cereza', 'Frutas y verduras', 'Frutas y verduras', '🍒', 2346399, 63.3, 1.04, 0.19, null, 16.2, null, null, 0],
  ['Damasco', 'Frutas y verduras', 'Frutas y verduras', '🍑', 2710815, 43.5, 0.96, 0.41, null, 10.2, null, 1.51, 0],
  ['Limón', 'Frutas y verduras', 'Frutas y verduras', '🍋', null],
  ['Higos secos', 'Frutos secos y semillas', 'Despensa', '🟤', 746768, 249, 3.3, 0.92, null, 63.9, null, 9.8, 10],
  ['Tomate', 'Frutas y verduras', 'Frutas y verduras', '🍅', 1999634, 19, 0.7, 0.43, null, 3.84, null, 0.97, 0],
  ['Lechuga', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346391, 18.5, 1.09, 0.16, null, 4.07, null, null, 28.9],
  ['Lechuga escarola', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346388, 14.5, 0.74, 0.07, null, 3.37, null, null, 16.1],
  ['Lechuga costina', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346389, 17.5, 0.98, 0.07, null, 4.06, null, null, 23],
  ['Zanahoria', 'Frutas y verduras', 'Frutas y verduras', '🥕', 2258586, 45, 0.94, 0.35, null, 10.3, null, 3.1, 86.6],
  ['Cebolla', 'Frutas y verduras', 'Frutas y verduras', '🧅', 790646, 38, 0.83, 0.05, null, 8.61, null, 1.9, 1],
  ['Cebolla morada', 'Frutas y verduras', 'Frutas y verduras', '🧅', 790577, 44, 0.94, 0.1, null, 9.93, null, 2.2, 1],
  ['Ajo', 'Frutas y verduras', 'Frutas y verduras', '🧄', 1104647, 143, 6.62, 0.38, null, 28.2, null, 2.7, null],
  ['Papa', 'Frutas y verduras', 'Frutas y verduras', '🥔', 2346401, 81, 2.27, 0.36, null, 17.8, null, null, 2.74],
  ['Camote', 'Frutas y verduras', 'Frutas y verduras', '🍠', 2346404, 77.4, 1.58, 0.38, null, 17.3, null, null, 0],
  ['Zapallo italiano', 'Frutas y verduras', 'Frutas y verduras', '🥒', 2685568, 16, 0.98, 0.21, null, 3.27, null, 0.75, 0],
  ['Zapallo camote', 'Frutas y verduras', 'Frutas y verduras', '🎃', 2685570, 41.7, 1.15, 0.17, null, 10.5, null, 1.96, 0],
  ['Pimentón rojo', 'Frutas y verduras', 'Frutas y verduras', '🫑', 2258590, 27, 0.9, 0.13, null, 6.65, null, 1.16, 0],
  ['Pimentón verde', 'Frutas y verduras', 'Frutas y verduras', '🫑', 2258588, 19.7, 0.72, 0.11, null, 4.78, null, 0.94, 0],
  ['Pimentón amarillo', 'Frutas y verduras', 'Frutas y verduras', '🫑', 2258589, 26.6, 0.82, 0.12, null, 6.6, null, 1.07, 0],
  ['Pepino', 'Frutas y verduras', 'Frutas y verduras', '🥒', 2346406, 13.9, 0.63, 0.18, null, 2.95, null, null, 1.52],
  ['Brócoli', 'Frutas y verduras', 'Frutas y verduras', '🥦', 747447, 31, 2.57, 0.34, 0.04, 6.27, null, 2.4, 36],
  ['Coliflor', 'Frutas y verduras', 'Frutas y verduras', '🥦', 2685573, 22.9, 1.64, 0.24, null, 4.72, null, 1.95, 20],
  ['Espinaca', 'Frutas y verduras', 'Frutas y verduras', '🥬', 1999633, 21.6, 2.91, 0.6, null, 2.64, null, 1.59, 107],
  ['Repollo', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346407, 27.9, 0.96, 0.23, null, 6.38, null, null, 16.1],
  ['Repollo morado', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346408, 29.9, 1.24, 0.21, null, 6.79, null, null, 11.7],
  ['Choclo', 'Frutas y verduras', 'Frutas y verduras', '🌽', 2710826, 72.9, 2.79, 1.63, null, 14.7, null, 2.43, 0],
  ['Champiñón', 'Frutas y verduras', 'Frutas y verduras', '🍄', 1999629, 24.9, 2.89, 0.37, null, 4.08, null, 1.72, 6.44],
  ['Apio', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2346405, 14.8, 0.49, 0.16, null, 3.32, null, null, 97.2],
  ['Betarraga', 'Frutas y verduras', 'Frutas y verduras', '🟣', 2685576, 41, 1.69, 0.3, null, 8.79, null, 3.12, 112],
  ['Espárrago', 'Frutas y verduras', 'Frutas y verduras', '🌱', 2710823, 23.5, 1.44, 0.22, null, 5.1, null, 1.88, 2.46],
  ['Berenjena', 'Frutas y verduras', 'Frutas y verduras', '🍆', 2685577, 22.4, 0.85, 0.12, null, 5.4, null, 2.45, 0.44],
  ['Porotos verdes', 'Frutas y verduras', 'Frutas y verduras', '🫛', 2346400, 33.6, 1.97, 0.28, null, 7.41, null, 3.01, 0],
  ['Rúcula', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2710822, 25.9, 1.65, 0.33, null, 5.37, null, 2.28, 86.9],
  ['Kale', 'Frutas y verduras', 'Frutas y verduras', '🥬', 323505, 35, 2.92, 1.49, null, 4.42, null, 4.1, 53],
  ['Rabanito', 'Frutas y verduras', 'Frutas y verduras', '🔴', 2747665, 19.6, 0.66, 0.08, null, 4.06, null, 1.31, 51.2],
  ['Hinojo', 'Frutas y verduras', 'Frutas y verduras', '🌿', 2747655, 26.9, 0.92, 0.14, null, 5.49, null, 2.05, 49],
  ['Repollitos de Bruselas', 'Frutas y verduras', 'Frutas y verduras', '🥬', 2685575, 48.8, 3.98, 0.56, null, 9.62, null, 4.78, 25.7],
  ['Perejil', 'Frutas y verduras', 'Frutas y verduras', '🌿', null],
  ['Cilantro', 'Frutas y verduras', 'Frutas y verduras', '🌿', null],
  ['Huevos', 'Lácteos y huevos', 'Refrigerador', '🥚', 748967, 148, 12.4, 9.96, 3.2, 0.96, null, 0, 129],
  ['Pechuga de pollo', 'Carnes', 'Refrigerador', '🍗', 2646170, 112, 22.5, 1.93, 0.35, 0, null, null, 65.8],
  ['Trutro de pollo deshuesado', 'Carnes', 'Refrigerador', '🍗', 2646171, 149, 18.6, 7.92, 1.66, 0, null, null, 62.3],
  ['Carne molida 10% grasa', 'Carnes', 'Refrigerador', '🥩', 2514743, 190, 18.2, 12.8, 5.05, 0, null, null, 61.6],
  ['Carne molida 20% grasa', 'Carnes', 'Refrigerador', '🥩', 2514744, 248, 17.5, 19.4, 6.84, 0, null, null, 54.9],
  ['Lomo vetado', 'Carnes', 'Refrigerador', '🥩', 2646172, 260, 18.7, 20, 7.97, 0, null, null, 42.5],
  ['Filete de vacuno', 'Carnes', 'Refrigerador', '🥩', 2727573, 149, 21.1, 6.46, null, 0.18, null, null, 44.8],
  ['Lomo de cerdo', 'Carnes', 'Refrigerador', '🥩', 2646168, 174, 21.1, 9.47, 3.28, 0, null, null, 40.2],
  ['Pavo molido', 'Carnes', 'Refrigerador', '🦃', 2514747, 158, 17.3, 9.59, 2.26, 0, null, null, 80.2],
  ['Salmón', 'Pescados y mariscos', 'Refrigerador', '🐟', 2684441, 203, 20.3, 13.1, 2.28, 0, null, null, 49.5],
  ['Tilapia', 'Pescados y mariscos', 'Refrigerador', '🐟', 2684442, 100, 19, 2.48, 0.65, 0, null, null, 93.7],
  ['Camarones', 'Pescados y mariscos', 'Congelador', '🦐', 2684443, 75.7, 15.6, 0.8, null, 0.49, null, null, 475],
  ['Calamar', 'Pescados y mariscos', 'Congelador', '🦑', 2747671, 43.9, 8.81, 0.55, 0.22, 0.93, null, null, 272],
  ['Bacalao de profundidad', 'Pescados y mariscos', 'Congelador', '🐟', 2747668, 209, 14.9, 16.6, 2.67, 0.14, null, null, 109],
  ['Ostiones', 'Pescados y mariscos', 'Congelador', '🦪', 2747666, 78.5, 16.4, 0.42, 0.15, 2.28, null, null, 252],
  ['Arroz blanco', 'Abarrotes', 'Despensa', '🍚', 2512381, 370, 7.04, 1.03, null, 80.3, null, 0.15, 0.46],
  ['Arroz integral', 'Abarrotes', 'Despensa', '🍚', 2512380, 368, 7.25, 3.31, null, 76.7, null, 3.02, 0],
  ['Lentejas', 'Abarrotes', 'Despensa', '🫘', 2644283, 351, 23.6, 1.92, null, 62.2, null, null, 0],
  ['Garbanzos', 'Abarrotes', 'Despensa', '🫘', 2644282, 372, 21.3, 6.27, null, 60.4, null, null, 8.78],
  ['Avena', 'Desayuno', 'Despensa', '🥣', 2346396, 379, 13.5, 5.89, null, 68.7, null, null, 0.67],
  ['Harina', 'Abarrotes', 'Despensa', '🌾', 789890, 366, 10.9, 1.48, null, 77.3, null, null, 2],
  ['Azúcar', 'Abarrotes', 'Despensa', '🧂', 746784, 385, 0, 0.32, null, 99.6, null, null, 1],
  ['Sal', 'Condimentos y salsas', 'Despensa', '🧂', 746775, null, null, null, null, null, null, null, 38700],
  ['Fideos', 'Abarrotes', 'Despensa', '🍝', 2758998, 371, 15.1, 1.85, 0.49, 73.5, null, 4.2, 2.41],
  ['Pan blanco', 'Panadería', 'Despensa', '🍞', 2758993, 263, 9.5, 2.84, 1.03, 50, null, 2.2, 420],
  ['Nueces', 'Frutos secos y semillas', 'Despensa', '🌰', 2346394, 679, 14.6, 69.7, 6.05, 10.9, null, 5.21, 0],
  ['Almendras', 'Frutos secos y semillas', 'Despensa', '🌰', 2346393, 584, 21.5, 51.1, 3.78, 20, null, 10.8, 0],
  ['Maní', 'Frutos secos y semillas', 'Despensa', '🥜', 2515376, 551, 23.2, 43.3, null, 26.5, null, 8.01, 1.49],
  ['Castañas de cajú', 'Frutos secos y semillas', 'Despensa', '🌰', 2515374, 533, 17.4, 38.9, null, 36.3, null, 4.1, 4.76],
  ['Pistachos', 'Frutos secos y semillas', 'Despensa', '🌰', 2515379, 561, 20.5, 45, null, 27.7, null, 6.97, 0],
  ['Avellanas', 'Frutos secos y semillas', 'Despensa', '🌰', 2515375, 602, 13.5, 53.5, null, 26.5, null, 8.41, 0],
  ['Nueces de Brasil', 'Frutos secos y semillas', 'Despensa', '🌰', 2515373, 621, 15, 57.4, null, 21.6, null, 5.98, 0],
  ['Chía', 'Frutos secos y semillas', 'Despensa', '🌱', 2710819, 490, 17, 32.9, null, 38.3, null, null, 0],
  ['Linaza molida', 'Frutos secos y semillas', 'Despensa', '🌱', 2262075, 514, 18, 37.3, 3.28, 34.4, null, 23.1, 36.7],
  ['Semillas de zapallo', 'Frutos secos y semillas', 'Despensa', '🌱', 2515380, 515, 29.9, 40, null, 18.7, null, 5.08, 0],
  ['Semillas de maravilla', 'Frutos secos y semillas', 'Despensa', '🌻', 2515381, 571, 18.9, 48.4, null, 24.5, null, 7.22, 0],
];
const NUTRI_KEYS = ['kcal', 'prot', 'fat', 'sat', 'carbs', 'sugars', 'fiber', 'sodium'];
export const GENERICS = G.map(([name, aisle, section, emoji, fdc, ...v]) => ({
  name, aisle, section, emoji, fdc,
  per100: fdc ? Object.fromEntries(NUTRI_KEYS.map((k, i) => [k, v[i] ?? null])) : null,
}));
export function genericSearch(words, max = 6) {
  const q = tokens(words);
  if (!q.length) return [];
  return GENERICS.filter((g) => q.every((t) => tokens(g.name).some((w) => w.startsWith(t) || t.startsWith(w.slice(0, 4)))))
    .slice(0, max);
}
export function itemFromGeneric(g, overrides = {}) {
  return {
    name: g.name, section: g.section, category: g.aisle, emoji: g.emoji, level: 3, min_level: 1,
    image_url: null, product_ref: 'generico:' + slugify(g.name),
    meta: { generic: true, nutrition: g.per100 ? nutritionFromPer100(g.per100, 'USDA FoodData Central, registro ' + g.fdc, 'https://fdc.nal.usda.gov/food-details/' + g.fdc + '/nutrients') : null },
    ...overrides,
  };
}
export function genericOf(item) {
  const ref = item && item.product_ref;
  if (ref && ref.startsWith('generico:')) return GENERICS.find((g) => 'generico:' + slugify(g.name) === ref) || null;
  return null;
}

// ---------- Información nutricional ----------
// Forma común: { per: '100 g', rows: [[nombre, valor]], source, url, note }
const NUTRI_LABELS = { kcal: ['Energía', 'kcal'], prot: ['Proteínas', 'g'], fat: ['Grasas totales', 'g'], sat: ['Grasas saturadas', 'g'],
  carbs: ['Hidratos de carbono', 'g'], sugars: ['Azúcares totales', 'g'], fiber: ['Fibra', 'g'], sodium: ['Sodio', 'mg'] };
const round1 = (n) => Math.round(Number(n) * 10) / 10;
export function nutritionFromPer100(per100, source, url = null, note = null) {
  const rows = NUTRI_KEYS.filter((k) => per100[k] !== null && per100[k] !== undefined)
    .map((k) => [NUTRI_LABELS[k][0], round1(per100[k]) + ' ' + NUTRI_LABELS[k][1]]);
  return rows.length ? { per: '100 g', rows, source, url, note, per100 } : null;
}
// Open Food Facts: nutriments por 100 g (el sodio viene en gramos).
export function nutritionFromOff(n, source = 'Open Food Facts') {
  if (!n) return null;
  const g = (k) => (n[k + '_100g'] !== undefined && n[k + '_100g'] !== '' ? Number(n[k + '_100g']) : null);
  const per100 = { kcal: g('energy-kcal'), prot: g('proteins'), fat: g('fat'), sat: g('saturated-fat'), carbs: g('carbohydrates'),
    sugars: g('sugars'), fiber: g('fiber'), sodium: g('sodium') === null ? null : g('sodium') * 1000 };
  return nutritionFromPer100(per100, source);
}
// Tabla de la página de la tienda: filas [nombre, 100 g, porción].
export function nutritionFromTable(t, source) {
  if (!t || !Array.isArray(t.rows) || !t.rows.length) return null;
  const rows = t.rows.filter((r) => r[0] && r[1] !== undefined).map((r) => [String(r[0]), String(r[1])]);
  const per100 = {};
  for (const r of t.rows) {
    const k = String(r[0]).toLowerCase();
    const v = parseFloat(String(r[1]).replace(',', '.'));
    if (Number.isNaN(v)) continue;
    if (/energ/.test(k) && /kcal/.test(k)) per100.kcal = v;
    else if (/prote/.test(k)) per100.prot = v;
    else if (/saturad/.test(k)) per100.sat = v;
    else if (/grasa.*total|^grasas?\b/.test(k)) per100.fat = v;
    else if (/az[uú]car/.test(k)) per100.sugars = v;
    else if (/hidratos|carboh/.test(k)) per100.carbs = v;
    else if (/fibra/.test(k)) per100.fiber = v;
    else if (/sodio/.test(k)) per100.sodium = v;
  }
  return { per: '100 g', rows, source, portion: t.portion || null, perPack: t.perPack || null, per100 };
}
// Imagen (SVG) de la tabla nutricional, para la segunda foto de la galería.
export function nutritionSvg(nut, title = '') {
  if (!nut || !nut.rows || !nut.rows.length) return null;
  const x = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const W = 600; const rowH = 44; const top = 132;
  const notes = [nut.note, nut.portion ? 'Porción: ' + nut.portion : null].filter(Boolean);
  const H = top + nut.rows.length * rowH + 40 + notes.length * 30 + 40;
  const wrap = (s, n = 52) => { const out = []; let cur = ''; for (const w of String(s).split(' ')) { if ((cur + ' ' + w).trim().length > n) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); } if (cur) out.push(cur); return out; };
  const rows = nut.rows.map((r, i) => {
    const y = top + i * rowH;
    return `<rect x="24" y="${y}" width="552" height="${rowH}" fill="${i % 2 ? '#ffffff' : '#f3f1ec'}"/>
      <text x="40" y="${y + 29}" font-size="22" fill="#1d1d1b">${x(r[0])}</text>
      <text x="560" y="${y + 29}" font-size="22" fill="#1d1d1b" text-anchor="end" font-weight="700">${x(r[1])}</text>`;
  }).join('');
  let y = top + nut.rows.length * rowH + 34;
  const extra = notes.flatMap((n) => wrap(n)).map((l) => { const t = `<text x="40" y="${y}" font-size="18" fill="#7a3d00">${x(l)}</text>`; y += 26; return t; }).join('');
  const src = `<text x="40" y="${H - 22}" font-size="16" fill="#6b6b66">${x('Fuente: ' + (nut.source || ''))}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">
    <rect width="${W}" height="${H}" rx="24" fill="#ffffff"/><rect x="24" y="24" width="552" height="${H - 48}" rx="12" fill="none" stroke="#1d1d1b" stroke-width="3"/>
    <text x="40" y="70" font-size="28" font-weight="800" fill="#1d1d1b">Información nutricional</text>
    <text x="40" y="104" font-size="20" fill="#4a4a46">${x((title ? wrap(title, 40)[0] + ' · ' : '') + 'por ' + (nut.per || '100 g'))}</text>
    ${rows}${extra}${src}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
// Sellos "ALTO EN" de la Ley 20.606 (límites de la etapa final, vigente desde junio de 2019), por 100 g o 100 ml.
export const ALTO_EN = { solid: { kcal: 275, sodium: 400, sugars: 10, sat: 4 }, liquid: { kcal: 70, sodium: 100, sugars: 5, sat: 3 } };
export function altoEn(per100, liquid = false) {
  if (!per100) return [];
  const lim = liquid ? ALTO_EN.liquid : ALTO_EN.solid;
  const out = [];
  if (per100.kcal > lim.kcal) out.push('calorías');
  if (per100.sugars > lim.sugars) out.push('azúcares');
  if (per100.sat > lim.sat) out.push('grasas saturadas');
  if (per100.sodium > lim.sodium) out.push('sodio');
  return out;
}
export const isLiquid = (item) => /\b(\d+(?:[.,]\d+)?\s?(ml|cc|l|lt|lts)\b)|leche|jugo|bebida|n[eé]ctar|agua|yogur(t)? bebible/i.test(String((item && item.name) || '') + ' ' + formatOf(item));
// Evaluación preliminar de la despensa: qué parte de los productos con datos lleva sellos y cuánto es fresco.
export function householdNutrition(items) {
  // Los alimentos naturales sin ingredientes agregados (genéricos) no llevan sellos según la ley.
  const withData = items.filter((it) => it.meta && !it.meta.generic && it.meta.nutrition && it.meta.nutrition.per100 && !it.meta.nutrition.approx);
  const aisles = groupByAisle(items).map((g) => ({ name: g.aisle.name, n: g.list.length }));
  const fresh = items.filter((it) => ['Frutas y verduras', 'Pescados y mariscos', 'Frutos secos y semillas'].includes(aisleOf(it))).length;
  const sellos = withData.map((it) => ({ it, s: altoEn(it.meta.nutrition.per100, isLiquid(it)) }));
  const flagged = sellos.filter((x) => x.s.length);
  const count = (k) => flagged.filter((x) => x.s.includes(k)).length;
  const food = items.filter((it) => !['Limpieza', 'Higiene personal', 'Mascotas', 'Ferretería y hogar', 'Bebés'].includes(aisleOf(it)));
  return {
    food: food.length, withData: withData.length, fresh, aisles,
    flagged: flagged.length, byKind: { calorías: count('calorías'), azúcares: count('azúcares'), 'grasas saturadas': count('grasas saturadas'), sodio: count('sodio') },
    examples: flagged.slice(0, 6).map((x) => ({ name: x.it.name, s: x.s })),
  };
}

// ---------- Unidades ----------
// meta.pack = unidades por envase (por ejemplo 12 huevos). La cantidad de la despensa se guarda en unidades.
export function packOf(item) {
  const p = Number(item && item.meta && item.meta.pack);
  return p > 0 ? p : 1;
}
export function packFromName(item) {
  const n = String((item && item.name) || '') + ' ' + formatOf(item);
  const m = n.match(/(\d{1,3})\s?(?:un|und|unid|unidades|rollos|huevos)\b/i) || n.match(/\bx\s?(\d{1,3})\b/i) || n.match(/pack\s?(\d{1,3})\b/i);
  const v = m ? Number(m[1]) : 0;
  return v > 1 && v <= 200 ? v : 1;
}
export function unitsPatch(item, { packs = null, total = null, perPack = null } = {}) {
  const meta = { ...(item.meta || {}) };
  if (perPack !== null && perPack !== '' && Number(perPack) > 0) meta.pack = Number(perPack);
  const pack = Number(meta.pack) > 0 ? Number(meta.pack) : 1;
  let quantity = item.quantity === null || item.quantity === undefined || item.quantity === '' ? null : Number(item.quantity);
  if (total !== null && total !== '') quantity = Math.max(0, Number(total));
  else if (packs !== null && packs !== '') quantity = Math.max(0, (quantity || 0) + Number(packs) * pack);
  const patch = { meta, quantity };
  if (quantity !== null && !item.unit) patch.unit = 'un';
  if (quantity !== null) patch.level = quantity <= 0 ? 0 : item.min_quantity && quantity <= Number(item.min_quantity) ? 1 : 3;
  return patch;
}
export function unitsText(item) {
  const q = item.quantity;
  if (q === null || q === undefined || q === '') return '';
  const pack = packOf(item);
  const n = Number(q);
  if (pack > 1) {
    const full = Math.floor(n / pack);
    const rest = n - full * pack;
    return `${n} ${n === 1 ? 'unidad' : 'unidades'} (${full ? `${full} ${full === 1 ? 'envase' : 'envases'}` : ''}${full && rest ? ' y ' : ''}${rest ? `${rest} suelta${rest === 1 ? '' : 's'}` : ''})`;
  }
  return `${n} ${item.unit && !/^un/i.test(item.unit) ? item.unit : n === 1 ? 'unidad' : 'unidades'}`;
}

// ---------- Dictado por voz ----------
const NUM_WORDS = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, media: 0.5, medio: 0.5 };
const SPOKEN_UNITS = /^(paquetes?|cajas?|bolsas?|kilos?|kg|gramos?|litros?|botellas?|latas?|unidades?|bandejas?|mallas?|frascos?|sobres?|tarros?|packs?|docenas?|rollos?|envases?)$/i;
// "dos leches, un kilo de papas y una docena de huevos" -> [{name, qty, unit}]
export function parseSpoken(text) {
  const parts = String(text || '').toLowerCase().replace(/[.;]/g, ',')
    .split(/,|\s+y\s+|\s+e\s+|\s+tambi[eé]n\s+|\s+adem[aá]s\s+|\s+luego\s+|\s+m[aá]s\s+(?=\d|un|una|dos|tres)/)
    .map((p) => p.trim()).filter(Boolean);
  const out = [];
  for (let p of parts) {
    p = p.replace(/^(agrega(r)?|añad(e|ir)|anota(r)?|pon(er)?|compr[eé]|tengo|hay|quiero)\s+/, '').trim();
    let qty = 1; let unit = '';
    const w = p.split(/\s+/);
    if (/^\d+([.,]\d+)?$/.test(w[0])) { qty = Number(w.shift().replace(',', '.')); } else if (NUM_WORDS[w[0]] !== undefined) { qty = NUM_WORDS[w.shift()]; }
    if (w[0] === 'docena' || w[0] === 'docenas') { qty *= 12; w.shift(); unit = 'un'; } else if (w[0] && SPOKEN_UNITS.test(w[0])) { unit = w.shift(); }
    if (w[0] === 'de') w.shift();
    const name = w.join(' ').replace(/\s+de$/, '').trim();
    const query = name.split(' ').map((x, i) => (i === 0 && x.length > 4 ? x.replace(/(?<=[aeiouáéíóú])s$|(?<=[^aeiou])es$/, '') : x)).join(' ');
    if (name.length >= 2) out.push({ name: name.charAt(0).toUpperCase() + name.slice(1), query, qty: qty || 1, unit });
  }
  return out;
}

// ---------- Tiendas nuevas ----------
// Tiendas de Shopify con catálogo público (products.json) que la app puede leer desde la página.
export const SHOPIFY_STORES = [
  { name: 'Piwen', host: 'piwen.cl', aisle: 'Frutos secos y semillas' },
  { name: 'Puelo Café', host: 'puelocafe.cl', aisle: 'Desayuno' },
  { name: 'Paramicafe', host: 'paramicafe.cl', aisle: 'Desayuno' },
  { name: 'Salmon Marketplace', host: 'salmonmarketplace.cl', aisle: 'Pescados y mariscos' },
  { name: 'YourGoal Nutrition', host: 'yourgoal.cl', aisle: 'Otros' },
];
const stripHtml = (h) => String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
export function shopifyProduct(p, st) {
  if (!p || !p.handle) return null;
  const v = (p.variants || [])[0] || {};
  const money = (x) => (x === null || x === undefined || x === '' ? null : Math.round(Number(x)) || null);
  const price = money(v.price);
  const list = money(v.compare_at_price);
  const imgs = (p.images || []).map((i) => i.src).filter(Boolean);
  const body = stripHtml(p.body_html);
  const ingr = (body.match(/ingredientes?\s*:?\s*(.{10,400}?)(?:\.\s|$|informaci[oó]n nutricional|tabla)/i) || [])[1] || null;
  return {
    id: String(p.id), name: p.title, brand: p.vendor || st.name, url: `https://${st.host}/products/${p.handle}`,
    img: imgs[0] || null, imgs: imgs.slice(0, 8), price, list: list && price && list > price ? list : null,
    format: v.title && v.title !== 'Default Title' ? v.title : '', desc: body.slice(0, 600), ingredients: ingr, store: st.name,
  };
}
export function itemFromShop(p, overrides = {}) {
  const section = guessSection(p.name);
  return {
    name: p.name, section, category: aisleOf({ name: p.name, section }), emoji: guessEmoji(p.name, section), level: 3, min_level: 1,
    image_url: p.img || null, product_ref: slugify(p.store) + ':' + p.id, note: p.url,
    meta: { brand: p.brand, images: p.imgs || [], fmt: p.format || '', desc: p.desc || '', ingredients: p.ingredients || null,
      links: { [p.store]: { url: p.url, name: p.name } }, pack: packFromName(p) },
    ...overrides,
  };
}
// Filtro local del catálogo de una tienda por las palabras buscadas.
export function filterByWords(list, words, getText = (p) => p.name + ' ' + (p.brand || '')) {
  const q = tokens(words);
  if (!q.length) return [];
  return list.filter((p) => { const t = tokens(getText(p)); return q.every((w) => t.some((x) => x.startsWith(w))); });
}

// ---------- Boletas por revisar ----------
// Una línea de boleta es "segura" si su mejor coincidencia supera 0.8 y la segunda queda lejos.
export function classifyLine(line, candidates, getName = (c) => c.name) {
  const scored = candidates.map((c) => ({ c, s: matchScore(line.name, getName(c)) })).filter((x) => x.s >= 0.34)
    .sort((a, b) => b.s - a.s).slice(0, 4);
  const top = scored[0];
  const sure = Boolean(top && top.s >= 0.8 && (!scored[1] || scored[1].s < top.s - 0.15));
  return { sure, options: scored.map((x) => ({ ...x.c, score: Math.round(x.s * 100) / 100 })) };
}

// ---------- Gastos ----------
export const monthKey = (d) => String(d || '').slice(0, 7);
export function monthLabel(key) {
  const M = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const [y, m] = key.split('-').map(Number);
  return `${M[m - 1]} ${y}`;
}
export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}
export function receiptTotal(r) {
  if (Number(r.total) > 0) return Number(r.total);
  return (r.lines || []).reduce((a, l) => a + (Number(l.price) || 0) * (l.weighed ? 1 : Number(l.qty) || 1), 0);
}
export function monthSpend(receipts, key) {
  const list = receipts.filter((r) => monthKey(r.date) === key);
  const byAisle = {};
  for (const r of list) {
    for (const l of r.lines || []) {
      const a = l.aisle || aisleOf({ name: l.name });
      byAisle[a] = (byAisle[a] || 0) + (Number(l.price) || 0) * (l.weighed ? 1 : Number(l.qty) || 1);
    }
  }
  return { key, total: list.reduce((a, r) => a + receiptTotal(r), 0), receipts: list, byAisle };
}
// Promedio mensual de los n meses anteriores al mes indicado (meses sin boletas cuentan como 0
// solo si caen después de la primera boleta registrada).
export function monthAverage(receipts, key, n) {
  const first = receipts.map((r) => monthKey(r.date)).filter(Boolean).sort()[0];
  if (!first) return null;
  const keys = Array.from({ length: n }, (_, i) => shiftMonth(key, -(i + 1))).filter((k) => k >= first);
  if (!keys.length) return null;
  const total = keys.reduce((a, k) => a + monthSpend(receipts, k).total, 0);
  return { months: keys.length, avg: Math.round(total / keys.length), total };
}
export function cumulative(receipts, key, n) {
  const keys = Array.from({ length: n }, (_, i) => shiftMonth(key, -i));
  return { months: n, total: keys.reduce((a, k) => a + monthSpend(receipts, k).total, 0) };
}
export function monthSummaryText(receipts, key, householdName = 'la casa') {
  const m = monthSpend(receipts, key);
  const avg = monthAverage(receipts, key, 3);
  const top = Object.entries(m.byAisle).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return [`Gastos de ${householdName} en ${monthLabel(key)}: ${formatCLP(m.total)} en ${m.receipts.length} ${m.receipts.length === 1 ? 'boleta' : 'boletas'}.`,
    avg ? `Promedio ${avg.months === 1 ? 'del mes anterior' : `de los ${avg.months} meses anteriores`}: ${formatCLP(avg.avg)}.` : '',
    top.length ? 'Lo que más pesó: ' + top.map(([a, v]) => `${a} ${formatCLP(v)}`).join(', ') + '.' : ''].filter(Boolean).join('\n');
}

// =====================================================================
// v9: uso de cada producto y vencimientos por lote.
// =====================================================================

// Cuánto se usa un producto, a partir de sus compras ("buy") y agotados ("out").
export function usageStats(item, now = new Date()) {
  const ev = (Array.isArray(item && item.history) ? item.history : [])
    .map((e) => ({ t: e.t, at: Date.parse(e.at), qty: Number(e.qty) || 1 })).filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  const buys = ev.filter((e) => e.t === 'buy');
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const out = { buys: buys.length, firstBuy: buys[0] ? new Date(buys[0].at).toISOString().slice(0, 10) : null, everyDays: null, lastedDays: null, perWeek: null, sinceLast: null };
  if (!buys.length) return out;
  out.sinceLast = Math.max(0, Math.round((nowMs - buys[buys.length - 1].at) / DAY));
  const gaps = [];
  for (let i = 1; i < buys.length; i++) if (buys[i].at - buys[i - 1].at >= DAY / 2) gaps.push(buys[i].at - buys[i - 1].at);
  if (gaps.length) out.everyDays = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length / DAY);
  const lasted = [];
  for (let i = 0; i < buys.length; i++) {
    const end = ev.find((e) => e.t === 'out' && e.at > buys[i].at && (!buys[i + 1] || e.at <= buys[i + 1].at));
    if (end && end.at - buys[i].at >= DAY / 2) lasted.push(end.at - buys[i].at);
  }
  if (lasted.length) out.lastedDays = Math.round(lasted.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, lasted.length) / DAY);
  // Unidades por semana: lo comprado (sin la última compra, que aún se usa) en el tiempo transcurrido.
  if (buys.length >= 2) {
    const span = (buys[buys.length - 1].at - buys[0].at) / DAY;
    const units = buys.slice(0, -1).reduce((a, b) => a + b.qty, 0) * packOf(item);
    if (span >= 3) out.perWeek = Math.round((units / span) * 7 * 10) / 10;
  }
  return out;
}

// Lotes: varias unidades del mismo producto con distinta fecha de vencimiento.
// meta.lots = [{ id, date: 'AAAA-MM-DD', qty }]; expires_on guarda la fecha más próxima.
export function lotsOf(item) {
  const list = item && item.meta && Array.isArray(item.meta.lots) ? item.meta.lots : [];
  const lots = list.filter((l) => l && l.date).map((l) => ({ id: l.id || l.date, date: String(l.date).slice(0, 10), qty: Number(l.qty) > 0 ? Number(l.qty) : 1 }));
  if (!lots.length && item && item.expires_on) lots.push({ id: 'principal', date: String(item.expires_on).slice(0, 10), qty: hasNumber(item.quantity) && Number(item.quantity) > 0 ? Number(item.quantity) : 1 });
  return lots.sort((a, b) => a.date.localeCompare(b.date));
}
export function lotsPatch(item, lots) {
  const clean = lots.filter((l) => l.date && l.qty > 0).sort((a, b) => a.date.localeCompare(b.date));
  return { meta: { ...(item.meta || {}), lots: clean }, expires_on: clean.length ? clean[0].date : null };
}
export function addLot(item, date, qty = 1) {
  const lots = lotsOf(item);
  const same = lots.find((l) => l.date === date);
  if (same) same.qty += Number(qty) || 1;
  else lots.push({ id: date + '-' + Math.random().toString(36).slice(2, 6), date, qty: Number(qty) || 1 });
  return lotsPatch(item, lots);
}
export function removeLot(item, id) {
  return lotsPatch(item, lotsOf(item).filter((l) => l.id !== id));
}
// Al usar unidades se descuentan primero las que vencen antes.
export function useFromLots(item, units) {
  let left = Number(units) || 0;
  const lots = lotsOf(item).map((l) => ({ ...l }));
  for (const l of lots) { if (left <= 0) break; const take = Math.min(l.qty, left); l.qty -= take; left -= take; }
  return lotsPatch(item, lots);
}
export function lotStatus(date, now = new Date()) {
  const d = daysUntil(date, now);
  if (d === null) return { kind: '', label: '' };
  if (d < 0) return { kind: 'vencido', label: d === -1 ? 'venció ayer' : `venció hace ${-d} días` };
  if (d === 0) return { kind: 'hoy', label: 'vence hoy' };
  if (d <= 3) return { kind: 'pronto', label: d === 1 ? 'vence mañana' : `vence en ${d} días` };
  if (d <= 7) return { kind: 'semana', label: `vence en ${d} días` };
  return { kind: 'ok', label: `vence en ${d} días` };
}
