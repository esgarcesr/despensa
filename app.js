import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_ANON_KEY } from './config.js?v=9';
import { createLocalStore } from './store-local.js';
import {
  LEVELS, SECTIONS, CHAINS, CATEGORIES, guessEmoji, guessCategory, priority, isOnList,
  groupByPriority, shoppingList, boughtPatch, offersForList, totalsByChain, cheapestChain,
  bestPrice, pricesFor, isOffer, discountPct, formatCLP, byName,
  missingBaseProducts, guessSection, parseProductLink, BASE_PRODUCTS,
  imageAt, refOf, catalogByRef, catalogBySlug, jumboSlug, bestMatch, parseReceiptText, itemFromJumbo, tokens,
  withEvents, predictRunOut, expiryStatus, priceStats, isLowestSeen, matchRecipes, weeklySummary, summaryText,
  normalizeBarcode, catalogByBarcode,
  storeSearchUrl, tottusProduct, itemFromTottus, linkOf, withLink, detectReceiptChain, listReason, setListRules, listRules,
  suggestions, splitBasket,
  IMPORTANCE, importanceOf, nextAlertChange, formatOf, shortName, qtyLabel, imagesOf, itemFromMine,
  imageQuality, enhanceGray, smoothGray, otsuThreshold, ocrKeywords, matchPhoto, photoQuery,
  AISLES, aisleOf, groupByAisle, GENERICS, genericSearch, itemFromGeneric, genericOf,
  nutritionFromPer100, nutritionFromOff, nutritionFromTable, nutritionSvg, householdNutrition, altoEn, isLiquid,
  packOf, packFromName, unitsPatch, unitsText, parseSpoken, SHOPIFY_STORES, shopifyProduct, itemFromShop, filterByWords,
  classifyLine, monthKey, monthLabel, shiftMonth, monthSpend, monthAverage, cumulative, monthSummaryText, receiptTotal,
  usageStats, lotsOf, addLot, removeLot, useFromLots, lotStatus,
} from './logic.js?v=9';

const ZXING = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.23.0/umd/index.min.js';
const AUTO_KEY = 'despensa-auto-jumbo';
const PREDICT_KEY = 'despensa-prediccion-dias';
setListRules({ predictDays: Number(localStorage.getItem(PREDICT_KEY) ?? 3) });
// Tiendas cuyo precio la app puede leer sola. Las demás se buscan en su página y el precio se anota a mano o sale de la boleta.
const AUTO_CHAINS = ['Jumbo', 'Tottus'];

// Todo cambio de un producto pasa por aquí para registrar compras y agotados (predicción y resumen semanal).
async function update(id, patch, boughtQty) {
  const item = store.getState().items.find((x) => x.id === id);
  if (item && patch.quantity !== undefined && patch.quantity !== null && Number(patch.quantity) < Number(item.quantity) && lotsOf(item).length > 1 && !patch.meta) {
    patch = { ...patch, ...useFromLots(item, Number(item.quantity) - Number(patch.quantity)) };
  }
  return store.updateItem(id, withEvents(item, patch, new Date().toISOString(), boughtQty));
}

const zoomDlg = document.querySelector('#zoom');
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/';
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

// ---------- Catálogo de Jumbo ----------
// catalog.json: 300 productos con foto, descripción y tabla nutricional (datos de Jumbo.cl, con atribución).
let catalog = null;
async function loadCatalog() {
  if (catalog) return catalog;
  try {
    const r = await fetch('catalog.json');
    catalog = r.ok ? await r.json() : [];
  } catch {
    catalog = [];
  }
  return catalog;
}

// Búsqueda en vivo en Jumbo: su catálogo público acepta consultas desde otras páginas.
async function jumboSearch(text, n = 12) {
  const r = await fetch('https://www.jumbo.cl/api/catalog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullText: text, from: 0, to: n, orderBy: 'OrderByTopSaleDESC' }),
  });
  if (!r.ok) throw new Error('Jumbo no respondió (' + r.status + ')');
  const a = await r.json();
  return (a.products || []).filter((p) => p.items && p.items[0]).map((p) => ({
    slug: p.slug, name: p.items[0].name, brand: p.brand, img: (p.items[0].images || [])[0] || null,
    price: p.items[0].price, list: p.items[0].listPrice, cat: (p.categoryNames || []).join(' > '),
  }));
}
async function jumboBySlug(slug) {
  const res = await jumboSearch(slug.replace(/-/g, ' '), 8);
  return res.find((p) => p.slug === slug) || null;
}

// Búsqueda en vivo en Tottus: su búsqueda pública también responde a otras páginas.
async function tottusSearch(text, n = 24) {
  const r = await fetch('https://www.tottus.cl/s/browse/v1/search/cl?Ntt=' + encodeURIComponent(text) + '&page=1');
  if (!r.ok) throw new Error('Tottus no respondió (' + r.status + ')');
  const a = await r.json();
  return ((a.data && a.data.results) || []).map(tottusProduct).filter((p) => p && p.price).slice(0, n);
}

// Sodimac (Falabella): su búsqueda pública responde a otras páginas, con el mismo formato que Tottus.
async function sodimacSearch(text, n = 12) {
  const r = await fetch('https://www.sodimac.cl/s/search/v1/socl?q=' + encodeURIComponent(text));
  if (!r.ok) throw new Error('Sodimac no respondió (' + r.status + ')');
  const a = await r.json();
  return ((a.data && a.data.results) || []).map((x) => {
    const t = tottusProduct(x);
    if (!t) return null;
    return { ...t, url: 'https://www.sodimac.cl/sodimac-cl/product/' + t.id, imgs: (x.mediaUrls || []).slice(0, 6), store: 'Sodimac' };
  }).filter((p) => p && p.price).slice(0, n);
}

// Tiendas Shopify: se lee su catálogo público una vez por sesión y se filtra aquí.
const shopCache = {};
async function shopCatalog(st) {
  if (shopCache[st.host]) return shopCache[st.host];
  const KEY = 'despensa-tienda-' + st.host;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && Date.now() - saved.at < 3 * 86400000) return (shopCache[st.host] = Promise.resolve(saved.list));
  } catch { /* copia dañada */ }
  shopCache[st.host] = (async () => {
    const all = [];
    for (let page = 1; page <= 4; page++) {
      const r = await fetch(`https://${st.host}/products.json?limit=250&page=${page}`);
      if (!r.ok) break;
      const j = await r.json();
      const list = (j.products || []).map((x) => shopifyProduct(x, st)).filter(Boolean);
      all.push(...list);
      if (list.length < 250) break;
    }
    const slim = all.map((x) => ({ ...x, desc: (x.desc || '').slice(0, 240), imgs: (x.imgs || []).slice(0, 4) }));
    try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), list: slim })); } catch { /* sin espacio: queda en memoria */ }
    return slim;
  })().catch((e) => { delete shopCache[st.host]; throw e; });
  return shopCache[st.host];
}
async function shopsSearch(words) {
  const res = await Promise.allSettled(SHOPIFY_STORES.map((st) => shopCatalog(st)));
  return res.flatMap((r) => (r.status === 'fulfilled' ? filterByWords(r.value, words) : [])).slice(0, 12);
}

// Lector de páginas de producto de otras tiendas (función "tienda" del proyecto en Supabase).
async function readStorePage(url) {
  if (!store.storePage) throw new Error('Leer otras tiendas necesita el modo compartido');
  return store.storePage(url);
}

const $ = (sel) => document.querySelector(sel);
const view = $('#view');
const editor = $('#editor');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ui = {
  tab: 'inicio',
  search: '',
  section: '',
  showOk: false,
  minDiscount: Number(localStorage.getItem('despensa-min-descuento') || 0),
  pendingEmail: '',
  view: localStorage.getItem('despensa-vista') || 'list',
  theme: localStorage.getItem('despensa-tema') || 'light',
  group: localStorage.getItem('despensa-agrupar') || 'pasillo',
  aisle: '',
  design: localStorage.getItem('despensa-diseno') || 'clasico',
};

let store;

// ---------- Arranque ----------

async function start() {
  applyTheme(ui.theme);
  applyDesign(ui.design);
  if (SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY) {
    const { createSupabaseStore } = await import('./store-supabase.js?v=9');
    store = createSupabaseStore(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_ANON_KEY);
  } else {
    store = createLocalStore();
  }
  store.onChange(onStoreChange);
  try {
    await store.init();
  } catch (e) {
    showError(e);
  }
  render();
  if (!ui.autoTried && store.getState().household) { ui.autoTried = true; setTimeout(autoJumbo, 1500); }
  handleSharedLink();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Android: al compartir una página del supermercado con la app instalada, llega como ?url=…&text=…
function handleSharedLink() {
  const q = new URLSearchParams(location.search);
  const shared = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  if (!shared) return;
  history.replaceState(null, '', location.pathname);
  const s = store.getState();
  if (!s.household) return toast('Entra a tu hogar y vuelve a compartir el enlace.');
  addFromLink(shared);
}

async function addFromLink(text) {
  const slug = jumboSlug(text);
  if (slug) {
    const cat = await loadCatalog();
    let p = catalogBySlug(cat, slug);
    if (!p) {
      $('#sync').textContent = 'Buscando en Jumbo…';
      p = await jumboBySlug(slug).catch(() => null);
      $('#sync').textContent = '';
    }
    if (p) {
      openEditor(null, { ...itemFromJumbo(p), price: p.price, list: p.list });
      return toast('Producto de Jumbo: revisa y guarda.');
    }
  }
  const p = parseProductLink(text);
  if (!p) return toast('No reconocí ese enlace. Pega la dirección de la página del producto.');
  const link = p.chain ? { [p.chain]: { url: p.url } } : {};
  // Tottus: la dirección trae su número de producto, con eso se leen foto y precio.
  const tid = p.chain === 'Tottus' && (p.url.match(/\/articulo\/(\d+)/) || [])[1];
  if (tid) {
    $('#sync').textContent = 'Buscando en Tottus…';
    const res = await tottusSearch(p.name, 40).catch(() => []);
    $('#sync').textContent = '';
    const t = res.find((x) => x.id === tid);
    if (t) {
      openEditor(null, { ...itemFromTottus(t), prices: { Tottus: { price: t.price, list: t.list } } });
      return toast('Producto de Tottus: revisa y guarda.');
    }
  }
  // Lider trae el código de barras en la dirección: si está en la lista base, se usa su foto y ficha.
  if (p.gtin) {
    const cp = catalogByBarcode(await loadCatalog(), p.gtin);
    if (cp) {
      const base = itemFromJumbo(cp);
      openEditor(null, { ...base, barcode: p.gtin, meta: { links: link } });
      return toast(`Producto de ${p.chain}, encontrado en la lista base: revisa y guarda.`);
    }
  }
  const url = (text.match(/https?:\/\/\S+/) || [text.trim()])[0];
  $('#sync').textContent = 'Leyendo la página de la tienda…';
  const page = await readStorePage(url).catch((e) => ({ error: e.message }));
  $('#sync').textContent = '';
  if (page && !page.error && page.name) {
    const name = String(page.name).trim();
    const section = guessSection(name);
    const store = p.chain || new URL(page.url || url).hostname.replace(/^www\./, '');
    const meta = { links: { ...link, [store]: { url: page.url || url, name } }, images: page.images || [], brand: page.brand || '',
      desc: page.description || '', ingredients: page.ingredients || null, pack: packFromName({ name }) };
    const nut = page.nutrition && nutritionFromTable(page.nutrition, store);
    if (nut) meta.nutrition = nut;
    openEditor(null, { name, section, category: aisleOf({ name, section }), note: page.url || url, barcode: page.gtin || p.gtin || '',
      image_url: (page.images || [])[0] || null, meta, prices: page.price && p.chain ? { [p.chain]: { price: page.price } } : {} });
    return toast(`Leí el producto de ${store}: revisa y guarda.`);
  }
  openEditor(null, { name: p.name, section: guessSection(p.name), note: p.url, barcode: p.gtin || '', meta: { links: link } });
  toast(page && page.error ? `No pude leer esa página (${page.error}). Revisa el nombre y guarda.` : 'Revisa el nombre y guarda.');
}

// ---------- Botón ＋: formas de agregar ----------

function openAddMenu() {
  const opt = (action, ico, title, sub, cls = '') => `<button type="button" class="add-opt ${cls}" data-action="${action}">
      <span class="ico">${ico}</span><b>${title}</b><small>${sub}</small></button>`;
  const file = (input, ico, title, sub, accept, capture = '') => `<label class="add-opt">
      <span class="ico">${ico}</span><b>${title}</b><small>${sub}</small>
      <input type="file" accept="${accept}" ${capture} data-input="${input}" hidden></label>`;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Agregar producto</h2>
    <div class="add-menu">
      ${opt('add-search', '🔎', 'Buscar en supermercados', 'Sin marca, lo que ya compras, Jumbo, Tottus, Sodimac y más')}
      ${opt('voice', '🎙️', 'Dictar por voz', 'Di los productos: «dos leches y un kilo de papas»')}
      ${opt('scan', '▥', 'Código de barras', 'Apunta la cámara al envase')}
      ${opt('scan-qr', '◳', 'Código QR', 'De un envase o de un enlace de tienda')}
      ${file('photo-search', '📷', 'Foto del producto', 'Lee el código o el nombre y lo busca', 'image/*', 'capture="environment"')}
      ${opt('open-base', '🧺', 'Lo que compras', 'Tus productos de las boletas, con foto')}
      ${file('receipt', '🧾', 'Boleta o pedido', 'Foto o PDF: suma todo lo comprado', 'image/*,application/pdf')}
      ${opt('add-manual', '✏️', 'Escribir a mano', 'Solo si lo demás no lo encuentra', 'last')}
    </div>
  </form>`;
  if (!editor.open) editor.showModal();
}

function openStoreSearch(prefill = '') {
  editor.innerHTML = `<form method="dialog" data-form="store-search">
    <h2>Buscar en supermercados</h2>
    <div class="addbar">
      <input name="q" autocomplete="off" enterkeyhint="search" placeholder="Producto o enlace de la tienda" value="${esc(prefill)}" required>
      <button class="primary">Buscar</button>
    </div>
    <p class="hint">Busca productos sin marca, lo que ya compras, Jumbo, Tottus, Sodimac y tiendas especializadas. Para las demás tiendas hay enlaces directos.</p>
    <div data-results></div>
  </form>`;
  if (!editor.open) editor.showModal();
  const input = editor.querySelector('[name="q"]');
  if (prefill) searchStores(prefill); else setTimeout(() => input.focus(), 50);
}

// Búsqueda universal: lo que ya compra, el catálogo, Jumbo y Tottus en vivo, y enlaces a las demás.
async function searchStores(words) {
  if (/https?:\/\//.test(words)) return addFromLink(words.trim());
  if (!editor.querySelector('[data-results]')) openStoreSearch(words);
  const box = editor.querySelector('[data-results]');
  box.innerHTML = '<div class="progress"><i style="width:35%"></i></div><p class="hint">Buscando en Jumbo y Tottus…</p>';
  const [mine, cat] = await Promise.all([loadMine(), loadCatalog()]);
  const q = tokens(words);
  const local = (list) => list.map((p) => ({ p, n: q.filter((t) => tokens(p.name + ' ' + (p.brand || '')).some((w) => w.startsWith(t))).length }))
    .filter((x) => x.n === q.length && q.length).map((x) => x.p);
  const fromMine = local(mine).slice(0, 6);
  const generic = genericSearch(words, 6);
  const [j, t, so, sh] = await Promise.allSettled([jumboSearch(words, 16), tottusSearch(words, 16), sodimacSearch(words, 8), shopsSearch(words)]);
  if (!editor.open || !editor.querySelector('[data-results]')) return;
  const jumbo = j.status === 'fulfilled' ? j.value : [];
  const tot = t.status === 'fulfilled' ? t.value : [];
  const sod = so.status === 'fulfilled' ? filterByWords(so.value, words) : [];
  const shops = sh.status === 'fulfilled' ? sh.value : [];
  const fromCat = jumbo.length ? [] : local(cat).slice(0, 8);
  ui.results = { mine: fromMine, jumbo, tottus: tot, cat: fromCat, generic, sodimac: sod, shop: shops };
  const row = (p, i, kind, img) => `<div class="result-row">
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<span class="emoji small">🛒</span>'}
      <div class="info"><div class="name wrap">${esc(p.name)}</div><div class="meta">${[p.brand, p.fmt || p.format].filter(Boolean).map(esc).join(' · ')}${p.price ? ` · ${formatCLP(p.price)}` : ''}${p.list > p.price ? ` <s>${formatCLP(p.list)}</s>` : ''}</div></div>
      <button type="button" class="primary" data-action="pick-result" data-kind="${kind}" data-index="${i}" aria-label="Agregar ${esc(p.name)}">＋</button>
    </div>`;
  const others = OTHER_STORES;
  box.innerHTML = `
    ${generic.length ? `<h3>Sin marca (fruta, verdura, carnes, a granel)</h3>${generic.map((g, i) => row({ name: g.name, fmt: g.aisle }, i, 'generic', null).replace('<span class="emoji small">🛒</span>', `<span class="emoji small">${esc(g.emoji)}</span>`)).join('')}` : ''}
    ${fromMine.length ? `<h3>Lo que ya compras</h3>${fromMine.map((p, i) => row(p, i, 'mine', p.img)).join('')}` : ''}
    <h3>Jumbo</h3>
    ${j.status === 'rejected' ? '<p class="hint">Jumbo no respondió ahora.</p>' : jumbo.length ? jumbo.map((p, i) => row(p, i, 'jumbo', p.img && imageAt(p.img, 250))).join('') : '<p class="empty">Jumbo no encontró productos con esas palabras.</p>'}
    ${fromCat.length ? `<h3>Lista base</h3>${fromCat.map((p, i) => row(p, i, 'cat', p.img && imageAt(p.img, 250))).join('')}` : ''}
    <h3>Tottus</h3>
    ${t.status === 'rejected' ? '<p class="hint">Tottus no respondió ahora.</p>' : tot.length ? tot.map((p, i) => row(p, i, 'tottus', p.img)).join('') : '<p class="empty">Tottus no encontró productos con esas palabras.</p>'}
    ${sod.length ? `<h3>Sodimac</h3>${sod.map((p, i) => row(p, i, 'sodimac', p.img)).join('')}` : ''}
    ${shops.length ? `<h3>Tiendas especializadas</h3>${shops.map((p, i) => row({ ...p, brand: p.store + (p.brand && p.brand !== p.store ? ' · ' + p.brand : '') }, i, 'shop', p.img)).join('')}` : ''}
    <h3>Otras tiendas</h3>
    <div class="chips wrap">${others.map(([c, u]) => `<a class="chip" href="${esc(u(words))}" target="_blank" rel="noopener">${esc(c)} ↗</a>`).join('')}</div>
    <p class="hint">En esas tiendas copia el enlace del producto y pégalo arriba: la app lee la foto, el precio, los ingredientes y la tabla nutricional cuando la página los trae. Datos e imágenes de cada tienda.</p>`;
}

// Agregar con un toque: queda como "Lleno" y se abre su ficha para ajustar.
async function addDirect(item, prices = []) {
  const s = store.getState();
  const dup = s.items.find((x) => (item.product_ref && x.product_ref === item.product_ref) || (item.barcode && x.barcode === item.barcode));
  if (dup) { toast(`${dup.name} ya está en tu despensa`); return openDetail(dup.id); }
  await store.addItem(item);
  const created = store.getState().items.filter((x) => x.name === item.name).pop();
  const chains = activeChains(s);
  const rows = prices.filter((p) => p.price && chains.includes(p.chain)).map((p) => ({ item_id: created.id, chain: p.chain, price: p.price, regular_price: p.list > p.price ? p.list : null, source: p.chain.toLowerCase() }));
  if (created && rows.length) await store.setPrices(rows);
  toast(`${item.name} agregado`);
  if (created) openDetail(created.id);
}

// Tiendas sin búsqueda desde la app: se abre su búsqueda y se pega el enlace del producto.
const OTHER_STORES = [
  ['Lider', (w) => storeSearchUrl('Lider', w)], ['Santa Isabel', (w) => storeSearchUrl('Santa Isabel', w)],
  ['Unimarc', (w) => storeSearchUrl('Unimarc', w)], ['PedidosYa Market', (w) => storeSearchUrl('PedidosYa Market', w)],
  ['Mercado Libre', (w) => storeSearchUrl('Mercado Libre', w)],
  ['Easy', (w) => 'https://www.easy.cl/search/' + encodeURIComponent(w)],
  ['Tika', (w) => 'https://tika.cl/search?q=' + encodeURIComponent(w)],
  ['La Barra', (w) => 'https://labarra.cl/search?q=' + encodeURIComponent(w)],
  ['Surlat', (w) => 'https://www.surlat.cl/?s=' + encodeURIComponent(w)],
  ['Sofruco', (w) => 'https://www.sofruco.cl/?s=' + encodeURIComponent(w)],
  ['Prix', (w) => 'https://www.prix.cl/?s=' + encodeURIComponent(w)],
  ['Outlet de Café', (w) => 'https://outletdecafe.cl/search?q=' + encodeURIComponent(w)],
  ['Coca-Cola en tu hogar', () => 'https://www.cocacolaentuhogar.cl/'],
];

function pickResult(kind, i) {
  const r = ui.results || {};
  const p = (r[kind] || [])[i];
  if (!p) return undefined;
  if (kind === 'generic') return act(() => addDirect(itemFromGeneric(p)));
  if (kind === 'shop') return act(() => addDirect(itemFromShop(p), [{ chain: p.store, price: p.price, list: p.list }]));
  if (kind === 'sodimac') {
    const base = itemFromTottus(p);
    return act(() => addDirect({ ...base, section: guessSection(p.name) === 'Despensa' ? 'Aseo' : guessSection(p.name), product_ref: 'sodimac:' + p.id,
      category: aisleOf({ name: p.name, section: 'Aseo' }), meta: { links: { Sodimac: { id: p.id, url: p.url, name: p.name } }, images: p.imgs || [], brand: p.brand, fmt: p.format || '' } },
    [{ chain: 'Sodimac', price: p.price, list: p.list }]));
  }
  if (kind === 'mine') return act(() => addDirect(itemFromMine(p), [{ chain: p.src, price: p.price, list: p.list }]));
  if (kind === 'tottus') return act(() => addDirect({ ...itemFromTottus(p), meta: { ...itemFromTottus(p).meta, images: p.imgs || [p.img].filter(Boolean), fmt: p.format || '' } }, [{ chain: 'Tottus', price: p.price, list: p.list }]));
  return act(() => addDirect(itemFromJumbo(p), [{ chain: 'Jumbo', price: p.price, list: p.list }]));
}

// ---------- Foto del producto ----------
const QUALITY_TIP = {
  dark: 'La foto salió oscura. Acércate a una luz o enciende el flash.',
  bright: 'La foto salió con mucho brillo. Inclina el envase para quitar el reflejo.',
  blurry: 'La foto salió movida. Apoya el codo y espera a que la cámara enfoque.',
  flat: 'El envase se ve con poco contraste. Prueba con la cara donde está el nombre grande.',
};

// Carga la foto en un lienzo de hasta 1600 px y devuelve sus versiones para leer.
async function photoCanvases(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const base = document.createElement('canvas');
  base.width = w; base.height = h;
  const ctx = base.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
  const quality = imageQuality(gray, w, h);
  const toCanvas = (g) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const cx = c.getContext('2d');
    const img = cx.createImageData(w, h);
    for (let j = 0, i = 0; j < g.length; j++, i += 4) { img.data[i] = img.data[i + 1] = img.data[i + 2] = g[j]; img.data[i + 3] = 255; }
    cx.putImageData(img, 0, 0);
    return c;
  };
  // En fotos oscuras o apagadas, suavizar antes evita que el grano se lea como letras.
  const noisy = quality.verdict === 'dark' || quality.verdict === 'flat';
  const enhanced = enhanceGray(noisy ? smoothGray(gray, w, h) : gray);
  const t = otsuThreshold(enhanced);
  const bw = enhanced.map((v) => (v > t ? 255 : 0));
  const rotate = (c) => {
    const r = document.createElement('canvas');
    r.width = c.height; r.height = c.width;
    const rx = r.getContext('2d');
    rx.translate(r.width, 0); rx.rotate(Math.PI / 2); rx.drawImage(c, 0, 0);
    return r;
  };
  const sharp = toCanvas(enhanced);
  return { bmp, quality, sharp, bw: toCanvas(bw), rotated: rotate(sharp) };
}

async function photoSearch(file) {
  const say = (t) => { $('#sync').textContent = t; };
  say('Leyendo la foto…');
  try {
    const pics = await photoCanvases(file);
    if ('BarcodeDetector' in window) {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'] });
      for (const src of [pics.bmp, pics.sharp, pics.bw]) {
        const codes = await det.detect(src).catch(() => []);
        if (codes.length) { say(''); return onScanResult(codes[0].rawValue); }
      }
    }
    const mine = await loadMine();
    const pantry = store.getState().items || [];
    const pantryName = (p) => [p.name, (p.meta || {}).brand].filter(Boolean).join(' ');
    const keywords = [];
    const tries = [['sharp', 'Leyendo el envase…'], ['bw', 'Probando con más contraste…'], ['rotated', 'Probando girada…']];
    if (!window.Tesseract) await loadScript(TESSERACT);
    const worker = await window.Tesseract.createWorker('spa');
    try {
      for (const [key, msg] of tries) {
        say(msg);
        const r = await ocrWords(pics[key], worker);
        const digits = (r.text.match(/\b\d{8,14}\b/) || [])[0];
        if (digits && normalizeBarcode(digits)) { say(''); return onBarcode(digits); }
        for (const k of ocrKeywords(r.words)) if (!keywords.includes(k)) keywords.push(k);
        if (matchPhoto(keywords, pantry, pantryName).length || matchPhoto(keywords, mine).length || keywords.length >= 4) break;
      }
    } finally {
      await worker.terminate();
    }
    say('');
    openPhotoResult({
      quality: pics.quality,
      keywords,
      pantry: matchPhoto(keywords, pantry, pantryName),
      mine: matchPhoto(keywords, mine),
    });
  } catch (e) {
    say('');
    showError(e);
  }
}

// Resultado de la foto: primero lo tuyo, luego la búsqueda en tiendas, y si no hay nada, qué hacer.
function openPhotoResult({ quality, keywords, pantry, mine }) {
  const q = photoQuery(keywords);
  ui.results = { ...(ui.results || {}), mine };
  const tip = quality.verdict !== 'ok' ? `<p class="hint warn">${esc(QUALITY_TIP[quality.verdict])}</p>` : '';
  const retry = `<label class="add-opt"><span class="ico">📷</span><b>Tomar otra foto</b><small>Con más luz, de frente al nombre</small>
      <input type="file" accept="image/*" capture="environment" data-input="photo-search" hidden></label>`;
  const fallbacks = `<div class="add-menu">
      ${retry}
      <button type="button" class="add-opt" data-action="scan"><span class="ico">▥</span><b>Escanear el código de barras</b><small>Lo más seguro: está atrás del envase</small></button>
      <button type="button" class="add-opt" data-action="search-stores" data-q="${esc(q)}"><span class="ico">🔎</span><b>Buscar por nombre</b><small>${q ? 'Con lo que alcancé a leer' : 'Escribe el producto'}</small></button>
    </div>`;
  const row = (p, html) => `<div class="result-row">${html}</div>`;
  const pantryRows = pantry.map((it) => row(it, `${thumb(it, true)}
      <div class="info"><div class="name wrap">${esc(it.name)}</div><div class="meta">Ya está en tu despensa</div></div>
      <button type="button" data-action="detail" data-id="${esc(it.id)}">Ver</button>`)).join('');
  const mineRows = mine.map((p, i) => row(p, `${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : '<span class="emoji small">🛒</span>'}
      <div class="info"><div class="name wrap">${esc(p.name)}</div><div class="meta">${[p.brand, p.fmt].filter(Boolean).map(esc).join(' · ')}</div></div>
      <button type="button" class="primary" data-action="pick-result" data-kind="mine" data-index="${i}" aria-label="Agregar ${esc(p.name)}">＋</button>`)).join('');
  const found = pantry.length || mine.length;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>${found ? '¿Es alguno de estos?' : 'No encontré el producto'}</h2>
    ${keywords.length ? `<p class="hint">Leí: ${esc(keywords.slice(0, 6).join(', '))}</p>` : '<p class="hint">No alcancé a leer palabras en el envase.</p>'}
    ${tip}
    ${pantryRows ? `<h3>En tu despensa</h3>${pantryRows}` : ''}
    ${mineRows ? `<h3>Lo que ya compras</h3>${mineRows}` : ''}
    ${found ? '<h3>¿No es ninguno?</h3>' : ''}
    ${fallbacks}
  </form>`;
  if (!editor.open) editor.showModal();
}

// Código QR o de barras: enlace de tienda, código de producto o texto para buscar.
function onScanResult(raw) {
  const v = String(raw || '').trim();
  if (/^https?:\/\//i.test(v)) return addFromLink(v);
  if (normalizeBarcode(v)) return onBarcode(v);
  return openStoreSearch(v);
}

async function onStoreChange(info = {}) {
  if (info.authChanged) {
    mineList = null;
    await store.reload?.().catch(showError);
  }
  if (info.fromOther) notifyOther(info);
  render();
  if (!ui.autoTried && store.getState().household) { ui.autoTried = true; setTimeout(autoJumbo, 1500); }
}

// Aviso de cambios del otro miembro (idea de Bring!). Funciona con la app abierta o recién minimizada.
function notifyOther(info) {
  const s = store.getState();
  if (info.table !== 'items' || !info.row) return;
  const who = (s.members.find((m) => m.user_id === info.row.updated_by) || {}).display_name || 'Alguien';
  const level = (LEVELS.find((l) => l.value === Number(info.row.level)) || {}).label;
  const text = info.eventType === 'INSERT'
    ? `${who} agregó ${info.row.name}`
    : `${who} marcó ${info.row.name}: ${level}`;
  toast(text);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    navigator.serviceWorker?.ready.then((reg) => reg.showNotification('Despensa', { body: text, icon: 'icon.svg', tag: 'despensa' }));
  }
}

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
}

function showError(e) {
  console.error(e);
  const msg = String(e && e.message ? e.message : e);
  if (/signups? not allowed|signup is disabled/i.test(msg)) return toast('El registro está cerrado. Pide a quien administra la despensa que lo abra.');
  if (/invalid login credentials/i.test(msg)) return toast('Correo o contraseña incorrectos.');
  toast('Error: ' + msg);
}

async function act(fn) {
  try {
    $('#sync').textContent = 'Guardando…';
    await fn();
    $('#sync').textContent = '';
  } catch (e) {
    $('#sync').textContent = '';
    showError(e);
  }
}

// ---------- Render general ----------

function activeChains(s) {
  return s.stores.map((x) => x.chain);
}

function render() {
  const s = store.getState();
  const tabs = $('#tabs');
  const fab = $('#fab');
  if (!s.me) return renderSignIn();
  if (!s.household) return renderSetup();
  $('#title').textContent = s.household.name;
  tabs.hidden = false;
  fab.hidden = ui.tab === 'ajustes';
  const ts = $('#topsearch');
  if (ts) { ts.hidden = false; if (ts.value !== ui.search) ts.value = ui.search; }
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const renderers = { inicio: renderHome, despensa: renderPantry, lista: renderList, ofertas: renderOffers, gastos: renderExpenses, ajustes: renderSettings };
  view.innerHTML = renderers[ui.tab](s);
  renderFabAlerts();
  if (!ui.extrasLoaded) {
    ui.extrasLoaded = true;
    loadPendingReceipt().then(renderFabAlerts).catch(() => {});
    loadExpenses().then(() => { if (ui.tab === 'inicio' && new Date().getDate() <= 3) render(); }).catch(() => {});
    refreshJoinRequests();
  }
}

// ---------- Entrada y creación del hogar ----------

function renderSignIn() {
  $('#tabs').hidden = true;
  $('#fab').hidden = true;
  $('#title').textContent = 'Despensa';
  view.innerHTML = ui.pendingEmail
    ? `<section class="card setup">
        <h2>Confirma tu correo</h2>
        <p>Enviamos un enlace a <b>${esc(ui.pendingEmail)}</b>. Tócalo para activar tu cuenta (puede abrirse en Safari o en otro navegador; da igual). Luego vuelve aquí y entra con tu correo y contraseña.</p>
        <button class="primary" data-action="change-email">Ya confirmé, entrar</button>
      </section>`
    : `<section class="card setup">
        <h2>Entra a tu despensa</h2>
        <p>Cada persona entra con su propio correo y una contraseña que elige aquí.</p>
        <form data-form="auth">
          <input name="email" type="email" autocomplete="email" placeholder="Tu correo" required>
          <input name="password" type="password" autocomplete="current-password" placeholder="Contraseña (mínimo 6 caracteres)" minlength="6" required>
          <button class="primary" name="mode" value="in">Entrar</button>
          <button name="mode" value="up">Crear cuenta nueva</button>
        </form>
      </section>`;
}

function renderSetup() {
  $('#tabs').hidden = true;
  $('#fab').hidden = true;
  $('#fab-alerts') && ($('#fab-alerts').hidden = true);
  const shared = store.mode === 'supabase';
  const pj = store.getState().pendingJoin;
  if (pj && pj.status === 'pendiente') {
    view.innerHTML = `<section class="card setup center">
      <h2>Solicitud enviada</h2>
      <p>Pediste unirte${pj.household ? ` a <b>${esc(pj.household)}</b>` : ''}. Alguien del hogar tiene que aprobarte en Ajustes.</p>
      <button type="button" class="primary" data-action="join-check">Ya me aprobaron</button>
      <button class="link" data-action="sign-out">Salir</button>
    </section>`;
    return;
  }
  if (pj && pj.status === 'rechazada') toast('Tu solicitud para unirte fue rechazada');
  view.innerHTML = `
    <section class="card setup">
      <h2>Crear un hogar</h2>
      <p>${shared ? 'Después podrás invitar a la otra persona con un código.' : 'Modo local: los datos quedan solo en este navegador. Para compartir, hay que configurar Supabase (ver LEEME.md).'}</p>
      <form data-form="create">
        <input name="name" placeholder="Nombre del hogar (ej. Casa)" required>
        <input name="display" placeholder="Tu nombre" required>
        <label class="check"><input type="checkbox" name="sample" checked> Partir eligiendo lo que compro habitualmente</label>
        <button class="primary">Crear</button>
      </form>
    </section>
    ${shared ? `<section class="card setup">
      <h2>Unirme a un hogar</h2>
      <p>Pide el código a quien creó el hogar (está en Ajustes).</p>
      <form data-form="join">
        <input name="code" placeholder="Código de 8 letras" autocapitalize="characters" required>
        <input name="display" placeholder="Tu nombre" required>
        <button>Unirme</button>
      </form>
      <button class="link" data-action="sign-out">Salir</button>
    </section>` : ''}`;
}


// ---------- Filas de productos ----------

function levelButtons(it) {
  return `<div class="levels" role="group" aria-label="Nivel">${LEVELS.map((l) =>
    `<button class="lvl lvl-${l.value}${Number(it.level) === l.value ? ' on' : ''}" data-action="level" data-id="${esc(it.id)}" data-level="${l.value}" aria-pressed="${Number(it.level) === l.value}">${l.label}</button>`).join('')}</div>`;
}

function qtyControls(it) {
  return `<div class="qty">
    <button data-action="qty" data-id="${esc(it.id)}" data-delta="-1" aria-label="Uno menos">−</button>
    <b>${esc(it.quantity)}${it.unit ? ' ' + esc(it.unit) : ''}</b>
    <button data-action="qty" data-id="${esc(it.id)}" data-delta="1" aria-label="Uno más">+</button>
  </div>`;
}

function itemRow(it, s, opts = {}) {
  const p = priority(it);
  const tracksQty = it.quantity !== null && it.quantity !== undefined && it.quantity !== '';
  const best = bestPrice(s.prices, it.id, activeChains(s));
  const offer = best && isOffer(best);
  return `<div class="item prio-${p}">
    ${thumb(it)}
    <div class="info" data-action="detail" data-id="${esc(it.id)}">
      <div class="name">${esc(it.name)}</div>
      <div class="meta">${esc(opts.showSection ? it.section : (it.category || guessCategory(it.section)))}${best ? ` · ${formatCLP(best.price)} en ${esc(best.chain)}` : ''}${offer ? ` <span class="badge offer">-${discountPct(best)}%</span>` : ''}${best && isLowestSeen(best) ? ' <span class="badge offer">precio más bajo</span>' : ''}${itemBadges(it)}</div>
    </div>
    ${tracksQty ? qtyControls(it) : levelButtons(it)}
  </div>`;
}

function itemBadges(it) {
  const ex = expiryStatus(it);
  const pr = Number(it.level) > 0 ? predictRunOut(it) : null;
  return `${ex ? ` <span class="badge ${ex.kind === 'semana' ? 'pronto' : 'ya'}">${esc(ex.label)}</span>` : ''}${pr && pr.daysLeft <= 5 ? ` <span class="badge">${pr.daysLeft <= 0 ? 'Debería estar por acabarse' : `Se acaba en ~${pr.daysLeft} d`}</span>` : ''}`;
}

// Foto del producto (se amplía al tocarla) o su ícono.
function thumb(it, small = false) {
  if (it.image_url) {
    return `<button class="thumb${small ? ' small' : ''}" data-action="zoom" data-src="${esc(imageAt(it.image_url, 750))}" aria-label="Ampliar foto de ${esc(it.name)}"><img src="${esc(it.image_url)}" alt="" loading="lazy"></button>`;
  }
  return `<button class="emoji${small ? ' small' : ''}" data-action="detail" data-id="${esc(it.id)}" aria-label="Ver ${esc(it.name)}">${esc(it.emoji || guessEmoji(it.name, it.section))}</button>`;
}

function openZoom(src) {
  zoomDlg.innerHTML = `<img src="${esc(src)}" alt="Foto ampliada"><p class="hint center">Toca para cerrar · Foto: Jumbo.cl</p>`;
  zoomDlg.showModal();
}

// ---------- Productos: lista y cuadrícula ----------

const VIEW_KEY = 'despensa-vista';
const VIEWS = [['list', '☰', 'Lista'], ['g1', '▢', 'Una por fila'], ['g2', '▦', 'Dos por fila'], ['g3', '▩', 'Tres por fila']];

function viewSwitch() {
  return `<div class="views" role="group" aria-label="Vista">${VIEWS.map(([v, icon, label]) =>
    `<button type="button" class="${ui.view === v ? 'on' : ''}" data-action="view" data-view="${v}" aria-label="${label}" title="${label}" aria-pressed="${ui.view === v}">${icon}</button>`).join('')}</div>`;
}

function picHtml(it, size = 250) {
  const img = it.image_url;
  return img ? `<img src="${esc(imageAt(img, size))}" alt="" loading="lazy">` : esc(it.emoji || guessEmoji(it.name, it.section));
}

// Nota corta a la derecha: vencimiento, cambio de alerta próximo u oferta.
function noteFor(it, s) {
  const ex = expiryStatus(it);
  if (ex) return `<span class="badge ${ex.kind === 'semana' ? 'pronto' : 'ya'}">${esc(ex.label)}</span>`;
  const nx = nextAlertChange(it);
  if (nx && nx.days <= 3) {
    const when = nx.days === 0 ? 'hoy' : nx.days === 1 ? 'mañana' : `en ${nx.days} d`;
    return `<span class="badge ${nx.to}">${nx.to === 'ya' ? 'Se acaba' : 'Pronto'} ${when}</span>`;
  }
  const best = s && bestPrice(s.prices, it.id, activeChains(s));
  if (best && isOffer(best)) return `<span class="badge offer">-${discountPct(best)}%</span>`;
  return '';
}

function subtitle(it) {
  return formatOf(it) || (it.meta && it.meta.brand) || it.category || it.section || '';
}

// La cantidad es un botón: un toque baja un nivel (o resta uno), sin abrir la ficha.
function qtyButton(it, p) {
  return `<button type="button" class="qtag ${p === 'ok' ? '' : p}" data-action="step-down" data-id="${esc(it.id)}" aria-label="${esc(it.name)}: ${esc(qtyLabel(it))}. Tocar para bajar">${esc(qtyLabel(it))}</button>`;
}

function prodRow(it, s) {
  const p = priority(it);
  return `<div class="prod prio-${p}" role="button" tabindex="0" data-action="detail" data-id="${esc(it.id)}">
    <span class="pic">${picHtml(it, 250)}</span>
    <span class="pname">${esc(shortName(it))}</span>
    <span class="pqty">${qtyButton(it, p)}</span>
    <span class="pfmt">${importanceOf(it) === 'esencial' ? '★ ' : ''}${esc(subtitle(it))}</span>
    <span class="pnote">${noteFor(it, s)}</span>
  </div>`;
}

function tile(it) {
  const p = priority(it);
  return `<div class="tile prio-${p}" role="button" tabindex="0" data-action="detail" data-id="${esc(it.id)}">
    <span class="tpic">${picHtml(it, ui.view === 'g1' ? 750 : 500)}<i class="tdot"></i></span>
    <span class="tinfo">
      <span class="tname">${esc(shortName(it))}</span>
      <span class="tqty">${qtyButton(it, p)}</span>
      <span class="tfmt">${importanceOf(it) === 'esencial' ? '★ ' : ''}${esc(subtitle(it))}</span>
    </span>
  </div>`;
}

// Las secciones largas se desplazan por dentro, para no perder de vista las demás.
function productView(list, s) {
  const long = list.length > (ui.view === 'g1' ? 3 : ui.view === 'list' ? 7 : 6);
  const inner = ui.view === 'list'
    ? `<div class="items">${list.map((it) => prodRow(it, s)).join('')}</div>`
    : `<div class="grid cols-${ui.view.slice(1)}">${list.map((it) => tile(it)).join('')}</div>`;
  return long ? `<div class="scroll">${inner}</div>` : inner;
}

// ---------- Inicio ----------

function renderHome(s) {
  const g = groupByPriority(s.items);
  const offers = offersForList(s.items, s.prices, activeChains(s), ui.minDiscount).slice(0, 3);
  const sum = weeklySummary(s.items, s.prices, activeChains(s));
  const recipes = matchRecipes(s.items);
  const ready = recipes.filter((r) => r.ready).length;
  const changing = g.ok.concat(g.pronto).map((it) => ({ it, nx: nextAlertChange(it) })).filter((x) => x.nx && x.nx.days <= 3)
    .sort((a, b) => a.nx.days - b.nx.days);
  const block = (title, list, cls, extra = '') => `<section class="block ${cls}" id="blk-${cls}">
      <h2>${title} <span class="count">${list.length}</span>${extra}</h2>
      ${list.length ? productView(list, s) : '<p class="empty">Nada aquí.</p>'}
    </section>`;
  if (!s.items.length) {
    return `<section class="card center">
      <h2>Tu despensa está vacía</h2>
      <p class="hint">Parte con los productos que compras habitualmente: salen de tus boletas, con foto y formato.</p>
      <button type="button" class="primary" data-action="open-base">Elegir lo que compro</button>
      <p class="hint">O toca ＋ para buscar en los supermercados.</p>
      <button type="button" class="link" data-action="help">Cómo usar la despensa</button>
    </section>`;
  }
  return `
    ${new Date().getDate() <= 3 && ui.expenses && monthSpend(ui.expenses.receipts, shiftMonth(monthKey(new Date().toISOString()), -1)).receipts.length ? `<section class="card row">
      <span style="flex:1">Ya está el resumen de gastos de ${esc(monthLabel(shiftMonth(monthKey(new Date().toISOString()), -1)))}.</span>
      <button type="button" class="primary" data-action="tab" data-tab="gastos">Ver</button></section>` : ''}
    <div class="stats">
      <button type="button" class="stat ya" data-action="goto" data-target="blk-ya"><b>${g.ya.length}</b><span>Comprar ya</span></button>
      <button type="button" class="stat pronto" data-action="goto" data-target="blk-pronto"><b>${g.pronto.length}</b><span>Pronto</span></button>
      <button type="button" class="stat ok" data-action="goto" data-target="blk-ok"><b>${g.ok.length}</b><span>Suficiente</span></button>
    </div>
    ${s.items.filter((it) => !it.image_url).length > 3 ? `<section class="card row">
      <span class="hint" style="flex:1">${s.items.filter((it) => !it.image_url).length} productos sin foto.</span>
      <button type="button" data-action="find-photos">Buscar fotos</button>
    </section>` : ''}
    ${changing.length ? `<section class="card">
      <h2>Cambian de alerta en los próximos días</h2>
      ${changing.slice(0, 5).map(({ it, nx }) => `<div class="offer-line" data-action="detail" data-id="${esc(it.id)}"><span>${esc(shortName(it))}</span><span class="meta">${nx.to === 'ya' ? 'a Comprar ya' : 'a Pronto'} ${nx.days === 0 ? 'hoy' : nx.days === 1 ? 'mañana' : `en ${nx.days} días`}</span></div>`).join('')}
      <p class="hint">Calculado con cada cuánto lo compras. Lo esencial avisa antes.</p>
    </section>` : ''}
    ${offers.length ? `<section class="card offers-strip">
      <h2>🏷️ Ofertas de lo que te falta</h2>
      ${offers.map((o) => `<div class="offer-line" data-action="detail" data-id="${esc(o.item.id)}"><span>${esc(shortName(o.item))}</span><span>${formatCLP(o.price.price)} en ${esc(o.price.chain)} <span class="badge offer">-${o.pct}%</span></span></div>`).join('')}
    </section>` : ''}
    ${block('Comprar ya', g.ya, 'ya')}
    ${block('Pronto', g.pronto, 'pronto')}
    <section class="block ok" id="blk-ok">
      <h2><button type="button" class="link" data-action="toggle-ok">Suficiente <span class="count">${g.ok.length}</span> ${ui.showOk ? '▲' : '▼'}</button></h2>
      ${ui.showOk ? productView(g.ok, s) : ''}
    </section>
    <section class="card week">
      <h2>Esta semana</h2>
      <p class="meta">${sum.bought.length} compras · ${sum.ranOut.length} agotados${sum.priced ? ` · gasto estimado ${formatCLP(sum.spend)}` : ''}</p>
      <div class="row two">
        <button type="button" data-action="open-summary">Resumen semanal</button>
        <button type="button" data-action="open-recipes">🍳 Recetas${ready ? ` (${ready})` : ''}</button>
      </div>
    </section>`;
}

// ---------- Despensa ----------

const GROUPS = [['pasillo', 'Por tipo'], ['lugar', 'Por lugar'], ['todo', 'Todo junto']];
function groupSwitch() {
  return `<div class="seg small" role="group" aria-label="Agrupar">${GROUPS.map(([v, l]) => `<button type="button" class="${ui.group === v ? 'on' : ''}" data-action="group" data-value="${v}" aria-pressed="${ui.group === v}">${l}</button>`).join('')}</div>`;
}
function renderPantry(s) {
  const q = tokens(ui.search);
  const match = (it) => !q.length || q.every((t) => tokens(it.name + ' ' + ((it.meta && it.meta.brand) || '')).some((w) => w.startsWith(t)));
  if (ui.group !== 'lugar') {
    const all = s.items.filter(match);
    const groups = groupByAisle(all);
    const shown = ui.group === 'todo' ? [{ aisle: { name: 'Todos tus productos', emoji: '🧺' }, list: all }] : groups.filter((g) => !ui.aisle || g.aisle.name === ui.aisle);
    return `
      ${ui.search ? `<p class="hint row">Tus productos con “${esc(ui.search)}”: ${all.length} <button type="button" class="chip" data-action="clear-search">Limpiar</button></p>` : ''}
      <div class="toolbar">${groupSwitch()}${viewSwitch()}</div>
      ${ui.group === 'pasillo' && groups.length > 1 ? `<div class="chips"><button type="button" class="chip${!ui.aisle ? ' on' : ''}" data-action="aisle" data-value="">Todo</button>${groups.map((g) => `<button type="button" class="chip${ui.aisle === g.aisle.name ? ' on' : ''}" data-action="aisle" data-value="${esc(g.aisle.name)}">${g.aisle.emoji} ${esc(g.aisle.name)}</button>`).join('')}</div>` : ''}
      ${shown.map((g) => `<section class="block"><h2>${g.aisle.emoji} ${esc(g.aisle.name)} <span class="count">${g.list.length}</span></h2>${productView(g.list.slice().sort(byName), s)}</section>`).join('')
        || (s.items.length ? `<div class="empty big"><p>No tienes productos que coincidan.</p>${ui.search ? `<button type="button" class="primary" data-action="search-stores" data-q="${esc(ui.search)}">Buscar “${esc(ui.search)}” en supermercados</button>` : ''}</div>` : '<p class="empty big">Aún no hay productos. Toca ＋ para agregar.</p>')}`;
  }
  const items = s.items.filter((it) => match(it) && (!ui.section || it.section === ui.section));
  const used = SECTIONS.filter((sec) => s.items.some((it) => it.section === sec.name)).concat(
    [...new Set(s.items.map((it) => it.section))].filter((n) => !SECTIONS.some((x) => x.name === n)).map((name) => ({ name, emoji: '📦' })),
  );
  const groups = used
    .map((sec) => ({ sec, list: items.filter((it) => it.section === sec.name).sort(byName) }))
    .filter((g) => g.list.length);
  return `
    ${ui.search ? `<p class="hint row">Tus productos con “${esc(ui.search)}”: ${items.length} <button type="button" class="chip" data-action="clear-search">Limpiar</button></p>` : ''}
    <div class="toolbar">${groupSwitch()}${viewSwitch()}</div>
    <div class="toolbar">
      <div class="chips">
        <button type="button" class="chip${ui.section === '' ? ' on' : ''}" data-action="section" data-section="">Todo</button>
        ${used.map((sec) => `<button type="button" class="chip${ui.section === sec.name ? ' on' : ''}" data-action="section" data-section="${esc(sec.name)}">${sec.emoji} ${esc(sec.name)}</button>`).join('')}
      </div>
    </div>
    ${groups.map((g) => `<section class="block"><h2>${g.sec.emoji} ${esc(g.sec.name)} <span class="count">${g.list.length}</span></h2>${productView(g.list, s)}</section>`).join('')
      || (s.items.length ? `<div class="empty big"><p>No tienes productos que coincidan.</p>${ui.search ? `<button type="button" class="primary" data-action="search-stores" data-q="${esc(ui.search)}">Buscar “${esc(ui.search)}” en supermercados</button>` : ''}</div>` : '<p class="empty big">Aún no hay productos. Toca ＋ para agregar.</p>')}`;
}

// ---------- Lista de compras ----------

function reasonBadge(it) {
  const r = listReason(it);
  if (r === 'ya') return '<span class="badge ya">Comprar ya</span>';
  if (r === 'pronto') return '<span class="badge pronto">Pronto</span>';
  if (r === 'prediccion') return '<span class="badge pronto">Se acabaría pronto</span>';
  if (r === 'recurrente') return `<span class="badge">Cada ${esc(it.meta.every_days)} días</span>`;
  return '<span class="badge">Agregado</span>';
}

function renderList(s) {
  const chains = activeChains(s);
  const groups = shoppingList(s.items);
  const totals = totalsByChain(s.items, s.prices, chains);
  const cheap = cheapestChain(totals);
  const split = splitBasket(s.items, s.prices, chains);
  const sugg = suggestions(s.items);
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  const names = s.items.filter((it) => !isOnList(it)).map((it) => it.name).sort((a, b) => a.localeCompare(b, 'es'));
  return `
    <form class="addbar" data-form="add-to-list">
      <input name="name" list="pantry-names" placeholder="Agregar a la lista" required>
      <datalist id="pantry-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <button class="primary">Agregar</button>
    </form>
    ${chains.length && count ? `<section class="card totals">
      <h2>Total estimado</h2>
      ${totals.map((t) => `<div class="total-line${cheap && cheap.chain === t.chain ? ' best' : ''}"><span>${esc(t.chain)}</span><span>${t.priced ? formatCLP(t.total) : '—'} <small>${t.priced}/${t.count} con precio</small></span></div>`).join('')}
      ${cheap ? `<p class="hint">Lo más barato para toda la lista: <b>${esc(cheap.chain)}</b>.</p>` : '<p class="hint">Agrega precios en cada producto para comparar supermercados.</p>'}
      ${split.groups.length > 1 ? `<h3>Repartiendo entre tiendas</h3>
        ${split.groups.map((g) => `<div class="total-line"><span>${esc(g.chain)} <small>${g.items.length} producto${g.items.length === 1 ? '' : 's'}</small></span><span>${formatCLP(g.total)}</span></div>`).join('')}
        <p class="hint">Total ${formatCLP(split.total)}${cheap && cheap.total > split.total ? `, ${formatCLP(cheap.total - split.total)} menos que todo en ${esc(cheap.chain)}` : ''}${split.missing ? `. ${split.missing} sin precio` : ''}.</p>` : ''}
    </section>` : ''}
    ${sugg.length ? `<section class="card">
      <h2>Sueles comprar</h2>
      <div class="chips">${sugg.map((x) => `<button class="chip" data-action="suggest-add" data-id="${esc(x.item.id)}">＋ ${esc(x.item.name)}</button>`).join('')}</div>
      <p class="hint">Según cada cuánto lo compras. Un toque lo agrega a la lista.</p>
    </section>` : ''}
    ${!chains.length ? '<p class="hint card">Elige tus supermercados en Ajustes para ver totales y ofertas.</p>' : ''}
    ${groups.map((g) => `<section class="block"><h2>${esc(g.category)}</h2>${g.items.map((it) => {
      const best = bestPrice(s.prices, it.id, chains);
      return `<div class="item list-item prio-${priority(it)}">
        <button class="check-btn" data-action="bought" data-id="${esc(it.id)}" aria-label="Marcar ${esc(it.name)} como comprado"></button>
        ${thumb(it, true)}
        <div class="info" data-action="detail" data-id="${esc(it.id)}">
          <div class="name">${esc(it.name)}</div>
          <div class="meta">${reasonBadge(it)}${best ? ` ${formatCLP(best.price)} en ${esc(best.chain)}${isOffer(best) ? ` <span class="badge offer">-${discountPct(best)}%</span>` : ''}` : ''}</div>
        </div>
      </div>`;
    }).join('')}</section>`).join('') || '<p class="empty big">La lista está vacía. Todo tiene stock suficiente.</p>'}`;
}

// ---------- Ofertas ----------

function renderOffers(s) {
  const chains = activeChains(s);
  const offers = offersForList(s.items, s.prices, chains, ui.minDiscount);
  const listed = s.items.filter((it) => isOnList(it)).sort(byName);
  return `
    <section class="card">
      <h2>Ofertas de lo que te falta</h2>
      ${offers.length ? offers.map((o) => `<div class="offer-line" data-action="edit" data-id="${esc(o.item.id)}">
          <span>${esc(o.item.emoji || guessEmoji(o.item.name, o.item.section))} ${esc(o.item.name)}</span>
          <span>${formatCLP(o.price.price)} <s>${formatCLP(o.price.regular_price)}</s> en ${esc(o.price.chain)} <span class="badge offer">-${o.pct}%</span></span>
        </div>`).join('') : '<p class="empty">No hay ofertas registradas para lo que falta.</p>'}
      <label class="inline">Avisar desde
        <select data-input="min-discount">${[0, 10, 15, 20, 30].map((n) => `<option value="${n}"${ui.minDiscount === n ? ' selected' : ''}>${n ? n + '% de descuento' : 'cualquier descuento'}</option>`).join('')}</select>
      </label>
    </section>
    <section class="card">
      <h2>Precios de lo que falta</h2>
      <p class="hint">Jumbo y Tottus actualizan su precio solos una vez al día al abrir la app. Santa Isabel, Lider, Unimarc, PedidosYa Market y Mercado Libre se anotan a mano o salen de la boleta. Cada precio queda en el historial del producto.</p>
      ${!chains.length ? '<p class="hint">Primero elige tus supermercados en Ajustes.</p>' : ''}
      ${chains.length ? listed.map((it) => {
        const ps = pricesFor(s.prices, it.id).filter((p) => chains.includes(p.chain));
        return `<div class="price-row" data-action="edit" data-id="${esc(it.id)}">
          <span>${esc(it.emoji || guessEmoji(it.name, it.section))} ${esc(it.name)}</span>
          <span class="meta">${ps.length ? ps.map((p) => `${esc(p.chain)} ${formatCLP(p.price)}${isLowestSeen(p) ? ' ⬇︎' : ''}`).join(' · ') : 'Sin precios · tocar para anotar'}</span>
        </div>`;
      }).join('') || '<p class="empty">La lista está vacía.</p>' : ''}
    </section>`;
}

// ---------- Ajustes ----------

function renderSettings(s) {
  const chains = activeChains(s);
  const shared = store.mode === 'supabase';
  const notif = 'Notification' in window ? Notification.permission : 'unsupported';
  return `
    <section class="card">
      <h2>Hogar</h2>
      <form data-form="rename" class="row">
        <input name="name" value="${esc(s.household.name)}" required>
        <button>Guardar</button>
      </form>
      ${shared ? `<p>Código para invitar: <b class="code">${esc(s.household.join_code)}</b></p>
        <button data-action="share-code">Compartir invitación</button>` : '<p class="hint">Modo local: para compartir con otra persona hay que configurar Supabase (LEEME.md).</p>'}
      <h3>Miembros</h3>
      <ul class="members">${s.members.map((m) => `<li>${esc(m.display_name || 'Sin nombre')}${s.me && m.user_id === s.me.id ? ' (tú)' : ''}</li>`).join('')}</ul>
      ${shared ? '<p class="hint">Quien se una con el código queda esperando hasta que alguien del hogar lo apruebe aquí.</p>' : ''}
    </section>
    ${joinRequestsBlock()}
    <section class="card row">
      <span style="flex:1"><b>Cómo usar la despensa</b><br><span class="hint">Qué hacer en cada parte de la app</span></span>
      <button type="button" class="primary" data-action="help">Ver guía</button>
    </section>
    <section class="card">
      <h2>Apariencia</h2>
      <div class="seg" role="group" aria-label="Tema">${[['light', 'Claro'], ['dark', 'Oscuro'], ['auto', 'Según el sistema']].map(([v, l]) => `<button type="button" class="${ui.theme === v ? 'on' : ''}" data-action="theme" data-value="${v}">${l}</button>`).join('')}</div>
      <h3>Diseño</h3>
      <div class="designs">${DESIGNS.map(([v, l, h]) => `<button type="button" class="design-opt d-${v}${ui.design === v ? ' on' : ''}" data-action="design" data-value="${v}" aria-pressed="${ui.design === v}"><i></i><b>${l}</b><small>${h}</small></button>`).join('')}</div>
      <h3>Vista de los productos</h3>
      ${viewSwitch()}
    </section>
    <section class="card">
      <h2>Productos</h2>
      <div class="stack">
        <button type="button" data-action="open-base">Elegir de lo que compro</button>
        <button type="button" data-action="open-catalog">Más productos de Jumbo</button>
        <button type="button" data-action="find-photos">Buscar fotos para los que no tienen</button>
        <label class="button">Cargar archivo de mi lista<input type="file" accept="application/json,.json" data-input="mine-file" hidden></label>
      </div>
      <p class="hint">"Lo que compro" sale de tus boletas. Datos e imágenes: Jumbo.cl y Tottus.cl.</p>
    </section>
    <section class="card">
      <h2>Mis supermercados</h2>
      <div class="chips">${CHAINS.map((c) => `<button class="chip${chains.includes(c) ? ' on' : ''}" data-action="toggle-chain" data-chain="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    </section>
    <section class="card">
      <h2>Automático</h2>
      <label class="inline">Agregar a la lista lo que se acabaría en
        <select data-input="predict-days">${[0, 2, 3, 5, 7].map((n) => `<option value="${n}"${listRules.predictDays === n ? ' selected' : ''}>${n ? n + ' días' : 'nunca'}</option>`).join('')}</select>
      </label>
      <p class="hint">Calculado con cada cuánto compras cada producto (necesita dos compras). En cada producto también puedes poner "Comprar cada N días".</p>
      ${AUTO_CHAINS.some((c) => chains.includes(c)) ? `<h3>Precios de Jumbo y Tottus</h3>
      <button data-action="jumbo-prices">Actualizar precios ahora</button>
      <p class="hint">Se hace solo una vez al día al abrir la app: guarda el precio de hoy y el normal, y avisa las ofertas de lo que falta.</p>` : ''}
      ${chains.includes('Tottus') ? `<button data-action="bulk-tottus">Vincular mis productos con Tottus</button>
      <p class="hint">Busca cada producto en Tottus y te muestra el más parecido para confirmar.</p>` : ''}
      <p class="hint">Santa Isabel, Lider, Unimarc, PedidosYa Market y Mercado Libre no dejan que la app lea sus precios. Se abren desde la ficha de cada producto, y sus precios se anotan a mano o salen de la boleta.</p>
    </section>
    <section class="card">
      <h2>Avisos</h2>
      ${notif === 'unsupported' ? '<p class="hint">Este navegador no permite avisos. En iPhone, primero agrega la app a la pantalla de inicio.</p>'
        : notif === 'granted' ? '<p>Avisos activados. Llegan cuando la otra persona cambia algo y la app está abierta o recién minimizada.</p>'
        : '<button data-action="enable-notif">Activar avisos</button><p class="hint">Avisan cuando la otra persona cambia algo.</p>'}
    </section>
    <section class="card">
      <h2>Respaldo</h2>
      <div class="row">
        <button data-action="export">Descargar respaldo</button>
        <label class="button">Importar<input type="file" accept="application/json" data-input="import" hidden></label>
      </div>
      <p class="hint">Sirve para pasar los productos del modo local al hogar compartido.</p>
    </section>
    <section class="card">
      <h2>Cuenta</h2>
      <p>${shared ? 'Conectado como ' + esc(s.me && s.me.name) : 'Modo local, sin cuenta.'}</p>
      ${shared ? '<button data-action="sign-out">Salir</button>' : ''}
    </section>
    <p class="hint center">Despensa v9</p>`;
}

// ---------- Editor de producto ----------

function openEditor(id, prefill = {}) {
  const s = store.getState();
  const it = id ? s.items.find((x) => x.id === id) : null;
  const chains = activeChains(s);
  const sec = it ? it.section : (prefill.section || ui.section || 'Despensa');
  const ps = it ? pricesFor(s.prices, it.id) : [];
  const priceOf = (c, f) => {
    const p = ps.find((x) => x.chain === c);
    if (p && p[f] !== null && p[f] !== undefined) return p[f];
    if (!it && c === 'Jumbo' && prefill.price) return f === 'price' ? prefill.price : (prefill.list && prefill.list > prefill.price ? prefill.list : '');
    const pp = !it && prefill.prices && prefill.prices[c];
    if (pp && pp.price) return f === 'price' ? pp.price : (pp.list && pp.list > pp.price ? pp.list : '');
    return '';
  };
  const meta = it ? it.meta || {} : prefill.meta || {};
  const img = it ? it.image_url : prefill.image_url;
  editor.innerHTML = `<form method="dialog" data-form="item" data-id="${esc(id || '')}">
    <h2>${it ? 'Editar producto' : 'Nuevo producto'}</h2>
    ${img ? `<img class="editor-img" src="${esc(img)}" alt="">` : ''}
    <input type="hidden" name="image_url" value="${esc(img || '')}">
    <input type="hidden" name="product_ref" value="${esc(it ? it.product_ref || '' : prefill.product_ref || '')}">
    <input type="hidden" name="meta" value="${esc(JSON.stringify(meta))}">
    <label>Nombre <input name="name" value="${esc(it ? it.name : prefill.name || '')}" required></label>
    <div class="row">
      <label>Ícono <input name="emoji" value="${esc(it ? it.emoji || '' : '')}" placeholder="auto" maxlength="4" class="short"></label>
      <label>Sección <select name="section">${SECTIONS.map((x) => `<option${x.name === sec ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    </div>
    <label>Tipo de producto (pasillo) <select name="category">${AISLES.map((a) => `<option${a.name === aisleOf(it || { name: prefill.name || '', section: sec, category: prefill.category }) ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <div class="row">
      <label>Nivel <select name="level">${LEVELS.map((l) => `<option value="${l.value}"${Number(it ? it.level : 3) === l.value ? ' selected' : ''}>${l.label}</option>`).join('')}</select></label>
      <label>Avisar desde <select name="min_level">${LEVELS.slice(0, 3).map((l) => `<option value="${l.value}"${Number(it ? it.min_level ?? 1 : 1) === l.value ? ' selected' : ''}>${l.label}</option>`).join('')}</select></label>
    </div>
    <label>Importancia <select name="importance">${IMPORTANCE.map((x) => `<option value="${x.value}"${(meta.importance || 'normal') === x.value ? ' selected' : ''}>${x.label}: ${x.hint.toLowerCase()}</option>`).join('')}</select></label>
    <fieldset class="units"><legend>Unidades</legend>
      <div class="row">
        <label>${it ? 'Sumar' : 'Compré'} <input name="buy_packs" type="number" min="0" step="1" inputmode="numeric" value="" placeholder="0" class="short"> envases</label>
        <label>de <input name="pack" type="number" min="1" step="1" inputmode="numeric" value="${esc(Number(meta.pack) > 0 ? meta.pack : packFromName(it || { name: prefill.name || '', meta }))}" class="short"> unidades</label>
      </div>
      <p class="hint">O escribe abajo el total de unidades directamente (por ejemplo, 17 huevos).</p>
    </fieldset>
    <details${it && it.quantity !== null && it.quantity !== undefined ? ' open' : ''}>
      <summary>Total de unidades y mínimo</summary>
      <div class="row">
        <label>Cantidad <input name="quantity" type="number" step="any" min="0" value="${esc(it ? it.quantity ?? '' : '')}" class="short"></label>
        <label>Mínimo <input name="min_quantity" type="number" step="any" min="0" value="${esc(it ? it.min_quantity ?? '' : '')}" class="short"></label>
        <label>Unidad <input name="unit" value="${esc(it ? it.unit || '' : '')}" placeholder="un, kg, L" class="short"></label>
      </div>
    </details>
    <div class="row">
      <label>Vence el <input name="expires_on" type="date" value="${esc(it ? it.expires_on || '' : prefill.expires_on || '')}"${it && lotsOf(it).length > 1 ? ' readonly title="Tiene varias fechas: edítalas en la ficha"' : ''}></label>
      <label>Código de barras <input name="barcode" inputmode="numeric" value="${esc(it ? it.barcode || '' : prefill.barcode || '')}" class="short"></label>
    </div>
    <label>Nota o enlace <input name="note" value="${esc(it ? it.note || '' : prefill.note || '')}" placeholder="Marca, tamaño o dirección del producto"></label>
    <label class="check"><input type="checkbox" name="manual_list"${it && it.manual_list ? ' checked' : ''}> Dejar en la lista aunque haya stock</label>
    <label>Comprar cada <input name="every_days" type="number" min="0" step="1" class="short" value="${esc(meta.every_days || '')}" placeholder="—"> días <span class="hint">(pasa sola a la lista; vacío = no)</span></label>
    ${chains.length ? `<fieldset><legend>Precios (CLP)</legend>
      ${chains.map((c) => `<div class="row price-edit"><span>${esc(c)}</span>
        <input name="price:${esc(c)}" type="number" min="0" placeholder="Hoy" value="${esc(priceOf(c, 'price'))}">
        <input name="regular:${esc(c)}" type="number" min="0" placeholder="Normal" value="${esc(priceOf(c, 'regular_price'))}">
      </div>`).join('')}
    </fieldset>` : '<p class="hint">Elige tus supermercados en Ajustes para anotar precios.</p>'}
    <div class="row actions">
      ${it ? '<button type="button" class="danger" data-action="delete-item">Eliminar</button>' : ''}
      <button type="button" data-action="close-editor">Cancelar</button>
      <button class="primary">Guardar</button>
    </div>
  </form>`;
  editor.showModal();
}

// ---------- Ficha del producto ----------
async function openDetail(id) {
  const s = store.getState();
  const it = s.items.find((x) => x.id === id);
  if (!it) return;
  const cat = it.product_ref ? await loadCatalog() : [];
  const c = catalogByRef(cat, it.product_ref);
  const chains = activeChains(s);
  const ps = pricesFor(s.prices, it.id).filter((p) => chains.includes(p.chain));
  const nutri = c && c.nutri;
  const m = it.meta || {};
  const nut = m.nutrition || (nutri && nutritionFromTable({ rows: nutri.rows }, 'Jumbo.cl')) || null;
  const photos = imagesOf(it).concat(c && c.imgs ? c.imgs : []).filter((v, i, a) => a.indexOf(v) === i);
  // La segunda foto es siempre la información nutricional: la foto real de la etiqueta o la tabla dibujada.
  const nutImg = m.nutrition_img || (nut ? nutritionSvg(nut, shortName(it)) : null);
  const imgs = nutImg ? [photos[0], nutImg].concat(photos.slice(1)).filter(Boolean) : photos;
  const ingr = m.ingredients || (c && c.ingredients) || null;
  const tracksQty = it.quantity !== null && it.quantity !== undefined && it.quantity !== '';
  const imp = importanceOf(it);
  const brand = (it.meta && it.meta.brand) || (c && c.brand) || '';
  editor.innerHTML = `<form method="dialog" data-form="none" class="detail">
    <h2 hidden>${esc(it.name)}</h2>
    ${imgs.length ? `<div class="gallery" data-gallery>${imgs.map((u) => `<img src="${esc(u.startsWith('data:') ? u : imageAt(u, 750))}" alt="${u === nutImg ? 'Información nutricional' : 'Foto de ' + esc(it.name)}" data-action="zoom" data-src="${esc(u.startsWith('data:') ? u : imageAt(u, 1000))}"${u === nutImg ? ' class="nutri-slide"' : ''}>`).join('')}</div>
      ${imgs.length > 1 ? `<div class="dots">${imgs.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}`
      : `<div class="gallery"><div class="gal-emoji">${esc(it.emoji || guessEmoji(it.name, it.section))}</div></div>`}
    <h2>${esc(shortName(it))}</h2>
    <p class="fmt">${[brand, formatOf(it), it.section].filter(Boolean).map(esc).join(' · ')}</p>
    ${lotsBlock(it)}
    <p class="ingr" data-ingr>${ingr ? `<b>Ingredientes:</b> ${esc(ingr)}${m.ingredients_note ? ` <span class="hint warn">${esc(m.ingredients_note)}</span>` : ''}` : genericOf(it) ? '<b>Ingredientes:</b> ' + esc(it.name) + ' (producto natural, sin ingredientes agregados).' : m.ingredients_missing ? '<span class="hint">No encontré los ingredientes de este producto. Puedes copiarlos del envase con «Agregar información nutricional».</span>' : '<span class="hint">Buscando ingredientes…</span>'}</p>
    ${nut && nut.note ? `<p class="hint warn">${esc(nut.note)}</p>` : ''}
    <h3>¿Cuánto queda?</h3>
    ${tracksQty ? `<div class="stepper">
        <button type="button" data-action="qty" data-id="${esc(it.id)}" data-delta="-1" aria-label="Uno menos">−</button>
        <output>${esc(qtyLabel(it))}</output>
        <button type="button" data-action="qty" data-id="${esc(it.id)}" data-delta="1" aria-label="Uno más">+</button>
      </div>`
      : `<div class="levels4" role="group" aria-label="Nivel">${LEVELS.map((l) => `<button type="button" class="l${l.value}${Number(it.level) === l.value ? ' on' : ''}" data-action="level" data-id="${esc(it.id)}" data-level="${l.value}" aria-pressed="${Number(it.level) === l.value}">${l.label}</button>`).join('')}</div>`}
    ${unitsBlock(it)}
    ${usageBlock(it)}
    <h3>Importancia</h3>
    <div class="seg" role="group" aria-label="Importancia">${IMPORTANCE.map((x) => `<button type="button" class="${imp === x.value ? 'on' : ''}" data-action="importance" data-id="${esc(it.id)}" data-value="${x.value}">${x.label}</button>`).join('')}</div>
    <p class="hint">${esc(IMPORTANCE.find((x) => x.value === imp).hint)}.</p>
    ${forecastBlock(it)}
    <div class="detail-actions">
      <button type="button" class="primary" data-action="bought-detail" data-id="${esc(it.id)}">Lo compré</button>
      <button type="button" data-action="${isOnList(it) ? 'unlist' : 'suggest-add'}" data-id="${esc(it.id)}">${isOnList(it) ? 'Quitar de la lista' : 'A la lista'}</button>
    </div>
    ${ps.length ? `<h3>Precios</h3>${ps.map((p) => {
      const st = priceStats(p.history);
      return `<div class="total-line"><span>${esc(p.chain)}</span><span>${formatCLP(p.price)}${p.regular_price > p.price ? ` <s>${formatCLP(p.regular_price)}</s>` : ''}${isLowestSeen(p) ? ' <span class="badge offer">más bajo</span>' : ''}</span></div>
        ${st && st.count > 1 ? `<p class="hint">Desde ${esc(st.since.split('-').reverse().join('/'))}: mínimo ${formatCLP(st.min)}, promedio ${formatCLP(st.avg)}, máximo ${formatCLP(st.max)}.</p>` : ''}`;
    }).join('')}` : ''}
    ${storesBlock(it, s)}
    <div data-variants></div>
    ${c && c.desc ? `<h3>Descripción</h3><p>${esc(c.desc)}</p>` : ''}
    ${m.desc && !(c && c.desc) ? `<h3>Descripción</h3><p>${esc(m.desc)}</p>` : ''}
    <h3>Información nutricional</h3>
    <div data-nutri>${nutri ? `<div class="table-wrap"><table class="nutri"><thead><tr>${nutri.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${nutri.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : nut ? nutritionTable(nut) : '<p class="hint">Buscando la información nutricional de este producto…</p>'}</div>
    ${nut && nut.per100 && !genericOf(it) && altoEn(nut.per100, isLiquid(it)).length ? `<p class="hint">Según la Ley 20.606 llevaría sello ALTO EN ${esc(altoEn(nut.per100, isLiquid(it)).join(', ').toUpperCase())}.</p>` : ''}
    <div class="row"><button type="button" data-action="nutri-manual" data-id="${esc(it.id)}">${nut ? 'Corregir información nutricional' : 'Agregar información nutricional'}</button></div>
    <p class="hint">Fotos y datos: ${esc([...new Set([nut && nut.source, 'la tienda de cada producto', 'Open Food Facts'].filter(Boolean))].join(', '))}.</p>
    <div class="row actions">
      <button type="button" data-action="edit-from-detail" data-id="${esc(it.id)}">Editar datos</button>
    </div>
  </form>`;
  ui.detailId = id;
  if (!editor.open) editor.showModal();
  wireGallery();
  loadVariants(it, c);
  if (!m.enriched) enrichItem(it, c).then((changed) => { if (changed && editor.open && ui.detailId === it.id) openDetail(it.id); }).catch(() => {});
}

// Vencimientos: una fila por fecha (lote), la más próxima primero.
function lotsBlock(it) {
  const lots = lotsOf(it);
  const fmt = (d) => d.split('-').reverse().join('/');
  return `<div class="lots" data-lots>
    ${lots.length ? lots.map((l) => { const st = lotStatus(l.date); return `<div class="lot ${st.kind}"><span><b>Vence ${esc(fmt(l.date))}</b> · ${esc(st.label)}</span><span>${esc(l.qty)} un <button type="button" class="link" data-action="lot-remove" data-id="${esc(it.id)}" data-lot="${esc(l.id)}" aria-label="Quitar vencimiento del ${esc(fmt(l.date))}">✕</button></span></div>`; }).join('')
      : '<p class="hint">Sin fecha de vencimiento anotada.</p>'}
    <details${lots.length ? '' : ''}><summary>Agregar fecha de vencimiento</summary>
      <div class="row"><input type="date" name="lot-date" aria-label="Fecha de vencimiento"><input type="number" name="lot-qty" min="1" step="1" value="1" class="short" aria-label="Unidades con esa fecha"> un
      <button type="button" class="primary" data-action="lot-add" data-id="${esc(it.id)}">Agregar</button></div>
      <p class="hint">Si tienes unidades con fechas distintas, agrega una fila por fecha. Al usar unidades se descuentan primero las que vencen antes.</p>
    </details>
  </div>`;
}
async function lotAction(id, how, lotId) {
  const it = store.getState().items.find((x) => x.id === id);
  if (!it) return;
  if (how === 'add') {
    const date = editor.querySelector('[name="lot-date"]').value;
    const qty = Number(editor.querySelector('[name="lot-qty"]').value) || 1;
    if (!date) return toast('Elige la fecha de vencimiento');
    await store.updateItem(id, addLot(it, date, qty));
  } else {
    await store.updateItem(id, removeLot(it, lotId));
  }
  openDetail(id);
}

// Cada cuánto se usa: compras, cuánto dura y unidades por semana.
function usageBlock(it) {
  const u = usageStats(it);
  const fmt = (d) => d.split('-').reverse().join('/');
  const lines = [];
  if (!u.buys) lines.push('Todavía no hay compras registradas. Marca «Lo compré» o suma unidades cada vez que compres, y aquí verás cada cuánto lo usan.');
  else {
    lines.push(`${u.buys} ${u.buys === 1 ? 'compra registrada' : 'compras registradas'} desde el ${fmt(u.firstBuy)}; la última hace ${u.sinceLast} ${u.sinceLast === 1 ? 'día' : 'días'}.`);
    if (u.everyDays) lines.push(`Lo compran cada ${u.everyDays} días en promedio.`);
    if (u.lastedDays) lines.push(`Cada compra dura unos ${u.lastedDays} días hasta acabarse.`);
    if (u.perWeek) lines.push(`Usan unas ${String(u.perWeek).replace('.', ',')} unidades por semana.`);
    if (u.buys === 1 && !u.lastedDays) lines.push('Con la próxima compra, o cuando se acabe, calculo cuánto dura.');
  }
  return `<h3>Uso</h3><div class="usage">${lines.map((l) => `<p>${esc(l)}</p>`).join('')}</div>`;
}

function nutritionTable(nut) {
  return `<div class="table-wrap"><table class="nutri"><thead><tr><th></th><th>${esc(nut.per || '100 g')}</th></tr></thead>
    <tbody>${nut.rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table></div>
    ${nut.portion ? `<p class="hint">Porción: ${esc(nut.portion)}${nut.perPack ? ` · ${esc(nut.perPack)} porciones por envase` : ''}</p>` : ''}`;
}

// Unidades: cuántas hay, cuántas trae cada envase, sumar una compra o fijar el total.
function unitsBlock(it) {
  const pack = packOf(it) > 1 ? packOf(it) : packFromName(it);
  const has = it.quantity !== null && it.quantity !== undefined && it.quantity !== '';
  return `<h3>Unidades</h3>
    <div class="units" data-units data-id="${esc(it.id)}">
      <p class="meta">${has ? esc(unitsText(it)) : 'Todavía no cuentas unidades de este producto.'}</p>
      <label>Unidades por envase <input type="number" min="1" step="1" inputmode="numeric" name="u-pack" value="${esc(pack)}" class="short"></label>
      <div class="row"><label>Compré <input type="number" min="1" step="1" inputmode="numeric" name="u-packs" value="1" class="short"> ${pack > 1 ? 'envases' : 'unidades'}</label>
        <label>vencen el <input type="date" name="u-date" aria-label="Vencen el (opcional)"></label>
        <button type="button" class="primary" data-action="units-add" data-id="${esc(it.id)}">Sumar</button></div>
      <div class="row"><label>Total de unidades <input type="number" min="0" step="any" inputmode="decimal" name="u-total" value="${esc(has ? it.quantity : '')}" class="short" placeholder="—"></label>
        <button type="button" data-action="units-set" data-id="${esc(it.id)}">Fijar total</button></div>
      <p class="hint">El total no considera envases: anota directamente cuántos hay (por ejemplo, 17 huevos).</p>
    </div>`;
}
async function applyUnits(id, how) {
  const it = store.getState().items.find((x) => x.id === id);
  const box = editor.querySelector('[data-units]');
  if (!it || !box) return;
  const val = (n) => box.querySelector(`[name="${n}"]`).value;
  const patch = how === 'add'
    ? unitsPatch(it, { packs: Number(val('u-packs')) || 1, perPack: val('u-pack') })
    : unitsPatch(it, { total: val('u-total') === '' ? 0 : Number(val('u-total')), perPack: val('u-pack') });
  const date = how === 'add' ? val('u-date') : '';
  if (date) {
    const added = (Number(val('u-packs')) || 1) * (Number(val('u-pack')) > 0 ? Number(val('u-pack')) : 1);
    Object.assign(patch, addLot({ ...it, meta: patch.meta }, date, added));
  }
  await update(id, patch, how === 'add' ? Number(val('u-packs')) || 1 : undefined);
  toast(how === 'add' ? 'Compra sumada' : 'Total actualizado');
  openDetail(id);
}

// Busca fotos del mismo producto, su información nutricional y sus ingredientes, y los guarda en el producto.
// Orden: Open Food Facts por código de barras, la página del producto en su tienda, el genérico, y al final un
// producto parecido, avisando que no es el mismo.
async function enrichItem(it, c) {
  const m = { ...(it.meta || {}) };
  const before = JSON.stringify(m);
  let reached = false;
  const addImgs = (list) => { m.images = [...new Set((m.images || []).concat(list || []).filter(Boolean))].slice(0, 10); };
  const g = genericOf(it);
  if (g && !m.nutrition && g.per100) m.nutrition = itemFromGeneric(g).meta.nutrition;
  if (it.barcode && (!m.nutrition || !m.ingredients || (m.images || []).length < 2)) {
    try {
      const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(it.barcode)}.json?fields=nutriments,ingredients_text_es,ingredients_text,image_front_url,image_nutrition_url,image_ingredients_url,image_packaging_url`);
      reached = true;
      const j = r.ok ? await r.json() : null;
      const pr = j && j.product;
      if (pr) {
        if (!m.nutrition) m.nutrition = nutritionFromOff(pr.nutriments, 'Open Food Facts (código ' + it.barcode + ')');
        if (!m.ingredients) m.ingredients = pr.ingredients_text_es || pr.ingredients_text || null;
        if (pr.image_nutrition_url && !m.nutrition_img) m.nutrition_img = pr.image_nutrition_url;
        addImgs([pr.image_front_url, pr.image_ingredients_url, pr.image_packaging_url]);
      }
    } catch { /* sin conexión con Open Food Facts */ }
  }
  const links = m.links || {};
  const pageUrl = (c && c.slug ? `https://www.jumbo.cl/${c.slug}/p` : null) || (links.Jumbo && links.Jumbo.url) || Object.values(links).map((l) => l && l.url).find(Boolean)
    || (/^https?:\/\//.test(it.note || '') ? it.note : null);
  if (pageUrl && store.storePage && (!m.nutrition || !m.ingredients || (m.images || []).length < 2)) {
    try {
      const page = await readStorePage(pageUrl);
      reached = true;
      if (page && !page.error) {
        addImgs(page.images);
        if (!m.ingredients && page.ingredients) m.ingredients = page.ingredients;
        if (!m.nutrition && page.nutrition) m.nutrition = nutritionFromTable(page.nutrition, new URL(page.url || pageUrl).hostname.replace(/^www\./, ''));
        if (!m.desc && page.description) m.desc = page.description;
        if (!it.barcode && page.gtin) await store.updateItem(it.id, { barcode: String(page.gtin) });
      }
    } catch { /* la tienda no respondió */ }
  }
  if (!m.nutrition && !(c && c.nutri)) {
    // Producto parecido con tabla: de la lista base o de los genéricos. Se avisa que no es el mismo.
    const cat = await loadCatalog();
    const withNut = cat.filter((x) => x.nutri && x.nutri.rows && x.nutri.rows.length);
    const best = bestMatch(shortName(it), withNut, (x) => x.name, 0.5) || null;
    const gen = !best && GENERICS.filter((x) => x.per100).map((x) => ({ x, s: tokens(it.name).filter((t) => tokens(x.name).some((w) => w.startsWith(t.slice(0, 5)))).length }))
      .sort((a, b) => b.s - a.s)[0];
    if (best) {
      m.nutrition = { ...nutritionFromTable({ rows: best.nutri.rows }, 'Jumbo.cl'), approx: true, note: `No es el producto: corresponde a ${best.name}.` };
    } else if (gen && gen.s) {
      m.nutrition = { ...itemFromGeneric(gen.x).meta.nutrition, approx: true, note: `No es el producto: corresponde a ${gen.x.name} genérico (USDA).` };
    }
  }
  if (!m.ingredients && !(c && c.ingredients) && !g) m.ingredients_missing = true;
  const needsNet = Boolean(it.barcode || (pageUrl && store.storePage));
  if (reached || !needsNet) m.enriched = new Date().toISOString().slice(0, 10);
  if (JSON.stringify(m) === before) return false;
  await store.updateItem(it.id, { meta: m });
  return true;
}

function openNutriManual(id) {
  const it = store.getState().items.find((x) => x.id === id);
  if (!it) return;
  const n = (it.meta && it.meta.nutrition && !it.meta.nutrition.approx && it.meta.nutrition.per100) || {};
  const f = (k, label, unit) => `<label>${label} <span class="hint">(${unit})</span><input name="${k}" type="number" step="any" min="0" inputmode="decimal" value="${esc(n[k] ?? '')}" class="short"></label>`;
  editor.innerHTML = `<form method="dialog" data-form="nutri-manual" data-id="${esc(id)}">
    <h2>Información nutricional</h2>
    <p class="hint">Copia la tabla del envase, columna «100 g» o «100 ml». Deja vacío lo que no aparezca.</p>
    <div class="grid2">${f('kcal', 'Energía', 'kcal')}${f('prot', 'Proteínas', 'g')}${f('fat', 'Grasas totales', 'g')}${f('sat', 'Grasas saturadas', 'g')}
    ${f('carbs', 'Hidratos de carbono', 'g')}${f('sugars', 'Azúcares totales', 'g')}${f('fiber', 'Fibra', 'g')}${f('sodium', 'Sodio', 'mg')}</div>
    <label>Porción <input name="portion" placeholder="Por ejemplo: 1 vaso (200 ml)" value="${esc((it.meta && it.meta.nutrition && it.meta.nutrition.portion) || '')}"></label>
    <label>Ingredientes <textarea name="ingredients" rows="3">${esc((it.meta && it.meta.ingredients) || '')}</textarea></label>
    <div class="row actions"><button type="button" data-action="detail" data-id="${esc(id)}">Volver</button><button class="primary">Guardar</button></div>
  </form>`;
  if (!editor.open) editor.showModal();
}
async function saveNutriManual(form) {
  const id = form.dataset.id;
  const it = store.getState().items.find((x) => x.id === id);
  const fd = new FormData(form);
  const per100 = {};
  for (const k of ['kcal', 'prot', 'fat', 'sat', 'carbs', 'sugars', 'fiber', 'sodium']) { const v = fd.get(k); if (v !== '' && v !== null) per100[k] = Number(v); }
  const meta = { ...(it.meta || {}) };
  const nut = Object.keys(per100).length ? nutritionFromPer100(per100, 'Ingresada a mano') : null;
  if (nut) { nut.portion = fd.get('portion') || null; meta.nutrition = nut; delete meta.nutrition_img; }
  const ingr = String(fd.get('ingredients') || '').trim();
  if (ingr) { meta.ingredients = ingr; delete meta.ingredients_missing; delete meta.ingredients_note; }
  await store.updateItem(id, { meta });
  toast('Información guardada');
  openDetail(id);
}

// Proyección: cuándo pasa a Pronto y a Comprar ya.
function forecastBlock(it) {
  const pr = predictRunOut(it);
  const nx = nextAlertChange(it);
  const p = priority(it);
  const fmt = (d) => d.split('-').reverse().slice(0, 2).join('/');
  const rows = [];
  rows.push(`<div class="fc ${p}"><i></i><span>Ahora: ${p === 'ya' ? 'Comprar ya' : p === 'pronto' ? 'Pronto' : 'Suficiente'}</span><span></span></div>`);
  if (nx) {
    rows.push(`<div class="fc ${nx.to}"><i></i><span>Pasa a ${nx.to === 'ya' ? 'Comprar ya' : 'Pronto'}</span><span>${nx.days === 0 ? 'hoy' : `${fmt(nx.date)} · ${nx.days} d`}</span></div>`);
    if (nx.to === 'pronto' && pr) rows.push(`<div class="fc ya"><i></i><span>Se acabaría</span><span>${fmt(pr.date)} · ${Math.max(0, pr.daysLeft)} d</span></div>`);
  }
  const buys = (it.history || []).filter((e) => e.t === 'buy');
  const why = pr ? `Lo compras cada ~${pr.everyDays} días.` : buys.length ? 'Con una compra más podré estimar cuándo cambia de alerta.' : 'Marca "Lo compré" cada vez que lo compres y la app aprende cada cuánto se acaba.';
  return `<h3>Alertas</h3><div class="forecast">${rows.join('')}</div><p class="hint">${why}</p>`;
}

function wireGallery() {
  const g = editor.querySelector('[data-gallery]');
  const dots = editor.querySelectorAll('.dots i');
  if (!g || !dots.length) return;
  g.addEventListener('scroll', () => {
    const i = Math.round(g.scrollLeft / Math.max(1, g.clientWidth));
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
  }, { passive: true });
}

// Ficha de Open Food Facts por código de barras (nutrición y fotos de quienes contribuyen).
async function loadOffFacts(it) {
  const box = editor.querySelector('[data-off]');
  if (!box) return;
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(it.barcode)}.json?fields=nutriments,ingredients_text_es,image_front_url`);
    const j = await r.json();
    const n = j && j.product && j.product.nutriments;
    if (!editor.open || ui.detailId !== it.id || !n || !Object.keys(n).length) return;
    const row = (label, k, unit) => (n[k + '_100g'] !== undefined ? `<tr><td>${label}</td><td>${esc(Math.round(n[k + '_100g'] * 10) / 10)} ${unit}</td></tr>` : '');
    box.innerHTML = `<h3>Información nutricional</h3><table class="nutri"><thead><tr><th></th><th>100 g</th></tr></thead><tbody>
      ${row('Energía', 'energy-kcal', 'kcal')}${row('Proteínas', 'proteins', 'g')}${row('Grasas', 'fat', 'g')}${row('Grasas saturadas', 'saturated-fat', 'g')}${row('Carbohidratos', 'carbohydrates', 'g')}${row('Azúcares', 'sugars', 'g')}${row('Fibra', 'fiber', 'g')}${row('Sodio', 'sodium', 'g')}
    </tbody></table>${j.product.ingredients_text_es ? `<p class="hint">${esc(j.product.ingredients_text_es)}</p>` : ''}<p class="hint">Datos: Open Food Facts.</p>`;
  } catch { /* sin datos */ }
}

// ---------- Ventanas: X arriba a la izquierda en todas ----------
function addSheetHead() {
  const form = editor.querySelector('form');
  if (!form || form.querySelector(':scope > .sheet-head')) return;
  const h = form.querySelector('h2');
  const head = document.createElement('div');
  head.className = 'sheet-head';
  head.innerHTML = `<button type="button" class="sheet-x" data-action="close-editor" aria-label="Cerrar">✕</button><div class="sheet-title">${h && !form.classList.contains('detail') ? esc(h.textContent) : ''}</div><span></span>`;
  if (h && !form.classList.contains('detail')) h.remove();
  form.prepend(head);
}
new MutationObserver(addSheetHead).observe(editor, { childList: true });

// Precio y enlace del producto en cada tienda. Jumbo y Tottus se leen solos; las demás se abren para buscar.
function storesBlock(it, s) {
  const mine = activeChains(s);
  const list = mine.length ? CHAINS.filter((c) => mine.includes(c)) : CHAINS;
  const rows = list.map((c) => {
    const p = s.prices.find((x) => x.item_id === it.id && x.chain === c);
    const link = linkOf(it, c) || (c === 'Jumbo' && it.product_ref && it.product_ref.startsWith('jumbo:') ? { url: 'https://www.jumbo.cl/' + it.product_ref.slice(6) + '/p' } : null);
    const when = p && p.updated_at ? ` <small>${esc(String(p.updated_at).slice(5, 10).split('-').reverse().join('/'))}</small>` : '';
    return `<div class="store-row">
      <span class="store-name">${esc(c)}</span>
      <span class="store-price">${p ? `${formatCLP(p.price)}${p.regular_price > p.price ? ` <s>${formatCLP(p.regular_price)}</s>` : ''}${when}` : '—'}</span>
      <span class="store-acts">
        ${link && link.url ? `<a class="chip" href="${esc(link.url)}" target="_blank" rel="noopener">Ver</a>` : ''}
        ${c === 'Tottus' ? `<button type="button" class="chip" data-action="tottus-link" data-id="${esc(it.id)}">${link ? 'Cambiar' : 'Vincular'}</button>`
          : `<a class="chip" href="${esc(storeSearchUrl(c, it.name))}" target="_blank" rel="noopener">Buscar</a>`}
      </span>
    </div>`;
  }).join('');
  return `<h3>En cada tienda</h3>${rows}
    <div class="row link-row">
      <input name="store-url" type="url" placeholder="Pegar enlace del producto en otra tienda">
      <button type="button" data-action="save-link" data-id="${esc(it.id)}">Guardar</button>
    </div>
    <p class="hint">Jumbo y Tottus actualizan su precio solos. En las demás, el precio se anota en Editar o sale de la boleta.</p>`;
}

// Elegir el producto equivalente en Tottus para leer su precio cada día.
async function openTottusLink(id) {
  const it = store.getState().items.find((x) => x.id === id);
  if (!it) return;
  $('#sync').textContent = 'Buscando en Tottus…';
  const res = await tottusSearch(tokens(it.name).slice(0, 4).join(' ') || it.name, 12).catch((e) => { showError(e); return []; });
  $('#sync').textContent = '';
  ui.tottusResults = res;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Vincular con Tottus</h2>
    <p class="meta">${esc(it.name)}</p>
    ${res.length ? res.map((t, i) => `<div class="result-row">
      ${t.img ? `<button type="button" class="thumb" data-action="zoom" data-src="${esc(t.img)}"><img src="${esc(t.img)}" alt="" loading="lazy"></button>` : ''}
      <div class="info"><div class="name wrap">${esc(t.name)}</div><div class="meta">${formatCLP(t.price)}${t.list ? ` <s>${formatCLP(t.list)}</s>` : ''}</div></div>
      <button type="button" class="primary" data-action="tottus-pick" data-index="${i}" data-id="${esc(id)}">Vincular</button>
    </div>`).join('') : '<p class="empty">Tottus no encontró ese producto. Prueba editando el nombre.</p>'}
    <p class="hint">Datos e imágenes: Tottus.cl</p>
    <div class="row actions"><button type="button" data-action="back-detail" data-id="${esc(id)}">Volver</button></div>
  </form>`;
  if (!editor.open) editor.showModal();
}

async function linkTottus(it, t) {
  await update(it.id, { meta: withLink(it, 'Tottus', { id: t.id, url: t.url, name: t.name }) });
  await store.setPrices([{ item_id: it.id, chain: 'Tottus', price: t.price, regular_price: t.list, source: 'tottus' }]);
}

function detailStatus(it) {
  const ex = expiryStatus(it);
  const pr = predictRunOut(it);
  const buys = (it.history || []).filter((e) => e.t === 'buy');
  const parts = [];
  if (ex) parts.push(`<span class="badge ${ex.kind === 'semana' ? 'pronto' : 'ya'}">${esc(ex.label)}</span>`);
  else if (it.expires_on) parts.push(`Vence el ${esc(String(it.expires_on).split('-').reverse().join('/'))}`);
  if (pr) parts.push(`Se compra cada ~${pr.everyDays} días; ${pr.daysLeft <= 0 ? 'debería estar por acabarse' : `se acabaría el ${esc(pr.date.split('-').reverse().join('/'))}`}`);
  else if (buys.length) parts.push('Con una compra más podré estimar cuándo se acaba');
  if (buys.length) parts.push(`Última compra: ${esc(String(buys[buys.length - 1].at).slice(0, 10).split('-').reverse().join('/'))}`);
  return parts.length ? `<p class="meta">${parts.join(' · ')}</p>` : '';
}

// Otros formatos del mismo producto (tamaño, sabor, color): del catálogo o buscando en Jumbo.
async function loadVariants(it, c) {
  const box = editor.querySelector('[data-variants]');
  if (!box || !it.product_ref) return;
  let list = c && c.variants ? c.variants : null;
  if (!list) {
    const base = tokens(it.name);
    if (!base.length) return;
    box.innerHTML = '<p class="hint">Buscando otros formatos…</p>';
    const res = await jumboSearch(base.slice(0, 3).join(' '), 30).catch(() => []);
    const self = res.find((p) => 'jumbo:' + p.slug === it.product_ref);
    const brand = self ? (self.brand || '').toLowerCase() : '';
    list = res.filter((p) => 'jumbo:' + p.slug !== it.product_ref && tokens(p.name)[0] === base[0]
      && (brand ? (p.brand || '').toLowerCase() === brand : tokens(p.name).filter((t) => base.includes(t)).length >= 2)).slice(0, 8);
  }
  if (!editor.open || ui.detailId !== it.id) return;
  ui.variants = list;
  box.innerHTML = list.length ? `<h3>Otros formatos</h3>${list.map((v, i) => `<div class="result-row">
      ${v.img ? `<button type="button" class="thumb" data-action="zoom" data-src="${esc(imageAt(v.img, 750))}"><img src="${esc(imageAt(v.img, 250))}" alt="" loading="lazy"></button>` : ''}
      <div class="info"><div class="name wrap">${esc(v.name)}</div><div class="meta">${v.price ? formatCLP(v.price) : ''}${v.list > v.price ? ` <s>${formatCLP(v.list)}</s>` : ''}</div></div>
      <button type="button" data-action="variant-switch" data-index="${i}" data-id="${esc(it.id)}">Cambiar</button>
      <button type="button" data-action="variant-add" data-index="${i}" data-id="${esc(it.id)}">＋</button>
    </div>`).join('')}<p class="hint">"Cambiar" reemplaza este producto por ese formato; "＋" lo agrega aparte.</p>` : '';
}

// ---------- Lo que compras (de las boletas) ----------
let mineList = null;
// Primero la lista privada del hogar (Supabase); si no hay, un mine.json junto a la app (modo local).
async function loadMine() {
  const hid = (store.getState().household || {}).id || '';
  if (mineList && mineList.hid === hid) return mineList;
  mineList = null;
  const keep = (list) => { list.hid = hid; return (mineList = list); };
  try {
    const priv = store.privateList ? await store.privateList() : null;
    if (Array.isArray(priv)) return keep(priv);
  } catch { /* sin lista privada */ }
  try {
    const r = await fetch('mine.json');
    return keep(r.ok ? await r.json() : []);
  } catch {
    return keep([]);
  }
}

// Cargar un archivo de lista ("Lo que compras") y guardarlo en el hogar.
async function importMineFile(file) {
  const list = JSON.parse(await file.text());
  if (!Array.isArray(list) || !list.every((p) => p && p.name)) throw new Error('El archivo no es una lista de productos.');
  if (store.savePrivateList) await store.savePrivateList(list);
  mineList = null;
  toast(`Lista de ${list.length} productos guardada${store.savePrivateList ? ' en tu hogar' : ''}`);
  openBase();
}

async function openBase() {
  const s = store.getState();
  const mine = await loadMine();
  if (!mine.length) return openCatalogBase(s, await loadCatalog());
  const have = new Set(s.items.map((it) => it.product_ref).filter(Boolean));
  const haveCode = new Set(s.items.map((it) => it.barcode).filter(Boolean));
  const avail = mine.filter((p) => !(p.ref && have.has(p.ref)) && !haveCode.has(p.ean));
  if (!avail.length) { toast('Ya tienes todo lo que sueles comprar.'); return openCatalogBase(s, await loadCatalog()); }
  ui.mineAvail = avail;
  const sections = [...new Set(avail.map((p) => p.section))];
  const picked = avail.filter((p) => p.pick).length;
  editor.innerHTML = `<form method="dialog" data-form="mine-base" class="base">
    <h2>Lo que compras</h2>
    <p class="hint">Salen de tus boletas de Jumbo, Santa Isabel y Tottus, ordenados por cuántas veces los compraste. Dejé marcados los que compras seguido o hace poco.</p>
    <input type="search" data-input="base-search" placeholder="Buscar en tus productos">
    <div class="chips">
      <button type="button" class="chip on" data-action="base-sec" data-section="">Todo</button>
      ${sections.map((sec) => `<button type="button" class="chip" data-action="base-sec" data-section="${esc(sec)}">${esc(sec)}</button>`).join('')}
    </div>
    <div class="row"><button type="button" class="chip" data-action="base-all" data-on="1">Marcar visibles</button><button type="button" class="chip" data-action="base-all" data-on="0">Desmarcar visibles</button></div>
    <div class="base-list">
      ${avail.map((p, i) => `<div class="base-row" data-section="${esc(p.section)}" data-text="${esc(tokens(p.name + ' ' + (p.brand || '')).join(' '))}">
        <label class="base-pick"><input type="checkbox" name="base" value="${i}"${p.pick ? ' checked' : ''}>
        ${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : '<span class="emoji small">🛒</span>'}
        <span><span class="name wrap">${esc(p.name)}</span><span class="meta">${[p.brand, p.fmt, p.src].filter(Boolean).map(esc).join(' · ')}${p.ok ? '' : ' · <i>parecido</i>'}</span></span></label>
      </div>`).join('')}
    </div>
    <p class="hint">"Parecido" quiere decir que lo encontré por el nombre y no por el código de barras: revisa que sea tu marca. Datos e imágenes: Jumbo.cl y Tottus.cl.</p>
    <div class="row actions">
      <button type="button" data-action="open-catalog">Más productos</button>
      <button class="primary" data-base-count>Agregar ${picked}</button>
    </div>
  </form>`;
  ui.baseSection = '';
  if (!editor.open) editor.showModal();
}

async function applyMineBase(form) {
  const s = store.getState();
  const idx = new FormData(form).getAll('base').map(Number);
  const chosen = idx.map((i) => ui.mineAvail[i]).filter(Boolean);
  editor.close();
  if (!chosen.length) return;
  await store.addItems(chosen.map((p) => itemFromMine(p)));
  const now = store.getState().items;
  const chains = activeChains(s);
  const rows = [];
  for (const p of chosen) {
    const it = now.find((x) => (p.ref && x.product_ref === p.ref) || x.name === p.name);
    if (it && p.price && chains.includes(p.src)) rows.push({ item_id: it.id, chain: p.src, price: p.price, regular_price: p.list > p.price ? p.list : null, source: 'boleta' });
  }
  if (rows.length) await store.setPrices(rows);
  toast(`${chosen.length} productos agregados. Baja el nivel de lo que tengas poco.`);
}

// ---------- Fotos para productos que no tienen ----------
async function findPhotos() {
  const s = store.getState();
  const todo = s.items.filter((it) => !it.image_url);
  if (!todo.length) return toast('Todos tus productos ya tienen foto.');
  const [mine, cat] = await Promise.all([loadMine(), loadCatalog()]);
  let n = 0;
  let found = 0;
  for (const it of todo) {
    $('#sync').textContent = `Buscando fotos ${++n}/${todo.length}…`;
    let patch = null;
    const byCode = it.barcode && (mine.find((p) => p.ean === it.barcode) || catalogByBarcode(cat, it.barcode));
    const m = byCode ? { item: byCode } : bestMatch(it.name, mine, (p) => p.name, 0.75) || bestMatch(it.name, cat, (p) => p.name, 0.75);
    if (m && m.item.ean) patch = { image_url: m.item.img, product_ref: it.product_ref || m.item.ref, meta: { ...(it.meta || {}), images: m.item.imgs || [m.item.img], fmt: (it.meta && it.meta.fmt) || m.item.fmt || '' } };
    else if (m) patch = { image_url: imageAt(m.item.img, 250), product_ref: it.product_ref || refOf(m.item) };
    else {
      const res = await jumboSearch(tokens(it.name).slice(0, 4).join(' ') || it.name, 8).catch(() => []);
      const j = bestMatch(it.name, res, (p) => p.name, 0.7);
      if (j && j.item.img) patch = { image_url: imageAt(j.item.img, 250), product_ref: it.product_ref || refOf(j.item) };
    }
    if (patch && patch.image_url) { await update(it.id, patch); found++; }
  }
  $('#sync').textContent = '';
  toast(`Fotos encontradas para ${found} de ${todo.length} productos.`);
}

// ---------- Tema ----------
const THEME_KEY = 'despensa-tema';
function applyTheme(t) {
  ui.theme = ['light', 'dark', 'auto'].includes(t) ? t : 'light';
  document.documentElement.dataset.theme = ui.theme;
  localStorage.setItem(THEME_KEY, ui.theme);
  const dark = ui.theme === 'dark' || (ui.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0f3d32' : '#14866d');
}

function openCatalogBase(s, cat) {
  const haveRef = new Set(s.items.map((it) => it.product_ref).filter(Boolean));
  const avail = cat.filter((p) => !haveRef.has(refOf(p)));
  if (!avail.length) return toast('Ya tienes todos los productos de la lista base.');
  const sections = [...new Set(avail.map((p) => p.section))];
  editor.innerHTML = `<form method="dialog" data-form="catalog-base" class="base">
    <h2>Lista base de Jumbo</h2>
    <input type="search" data-input="base-search" placeholder="Buscar en la lista base">
    <div class="chips">
      <button type="button" class="chip on" data-action="base-sec" data-section="">Todo</button>
      ${sections.map((sec) => `<button type="button" class="chip" data-action="base-sec" data-section="${esc(sec)}">${esc(sec)}</button>`).join('')}
    </div>
    <div class="base-list">
      ${avail.map((p) => `<div class="base-row" data-section="${esc(p.section)}" data-text="${esc(tokens([p.name].concat((p.variants || []).map((v) => v.name)).join(' ')).join(' '))}">
        <label class="base-pick"><input type="checkbox" name="base" value="${esc(p.slug)}">
        <img src="${esc(imageAt(p.img, 250))}" alt="" loading="lazy">
        <span>${esc(p.name)}</span></label>
        ${p.variants && p.variants.length ? `<select name="fmt:${esc(p.slug)}" aria-label="Formato de ${esc(p.name)}">
          <option value="">Este formato</option>
          ${p.variants.map((v, i) => `<option value="${i}">${esc(v.name)}</option>`).join('')}
        </select>` : ''}
      </div>`).join('')}
    </div>
    <p class="hint">Quedan como "Lleno"; después baja el nivel de lo que tengas poco. Si un producto tiene otros tamaños, sabores o colores, elige el formato en su menú. Datos e imágenes: Jumbo.cl</p>
    <div class="row actions">
      <button type="button" data-action="close-editor">Cancelar</button>
      <button class="primary" data-base-count>Agregar 0</button>
    </div>
  </form>`;
  ui.baseSection = '';
  editor.showModal();
}

function filterBase() {
  const q = tokens(editor.querySelector('[data-input="base-search"]')?.value || '');
  editor.querySelectorAll('.base-row').forEach((row) => {
    const okSec = !ui.baseSection || row.dataset.section === ui.baseSection;
    const okText = !q.length || q.every((t) => row.dataset.text.split(' ').some((w) => w.startsWith(t)));
    row.hidden = !(okSec && okText);
  });
}

// Precios de hoy en Jumbo para los productos vinculados (consulta en vivo, uno por uno).
async function refreshJumboPrices(onlyIds = null, quiet = false) {
  const s = store.getState();
  const chains = activeChains(s);
  const pick = (it) => !onlyIds || onlyIds.includes(it.id);
  const jumbo = chains.includes('Jumbo') ? s.items.filter((it) => pick(it) && it.product_ref && it.product_ref.startsWith('jumbo:')) : [];
  const tottus = chains.includes('Tottus') ? s.items.filter((it) => pick(it) && linkOf(it, 'Tottus')) : [];
  const total = jumbo.length + tottus.length;
  if (!total) { if (!quiet) toast('No hay productos vinculados a Jumbo o Tottus.'); return; }
  let done = 0;
  const rows = [];
  for (const it of jumbo) {
    $('#sync').textContent = `Precios ${++done}/${total}…`;
    const p = await jumboBySlug(it.product_ref.slice(6)).catch(() => null);
    if (p && p.price) rows.push({ item_id: it.id, chain: 'Jumbo', price: p.price, regular_price: p.list > p.price ? p.list : null, source: 'jumbo' });
  }
  for (const it of tottus) {
    $('#sync').textContent = `Precios ${++done}/${total}…`;
    const link = linkOf(it, 'Tottus');
    const res = await tottusSearch(link.name || it.name, 48).catch(() => []);
    const t = res.find((x) => x.id === String(link.id));
    if (t && t.price) rows.push({ item_id: it.id, chain: 'Tottus', price: t.price, regular_price: t.list, source: 'tottus' });
  }
  $('#sync').textContent = '';
  if (rows.length) await store.setPrices(rows);
  const now = store.getState();
  const needed = offersForList(now.items, now.prices, AUTO_CHAINS.filter((c) => chains.includes(c)), ui.minDiscount);
  if (quiet) {
    if (needed.length) {
      const msg = `Ofertas de lo que falta: ${needed.slice(0, 3).map((o) => `${o.item.name} en ${o.price.chain}`).join(', ')}${needed.length > 3 ? '…' : ''}`;
      toast(msg);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification('Despensa', { body: msg, icon: 'icon-192.png' }); } catch { /* algunos navegadores solo avisan desde el service worker */ }
      }
    }
    return;
  }
  const offers = rows.filter((r) => r.regular_price && r.regular_price > r.price).length;
  toast(`Precios actualizados: ${rows.length} de ${total}${offers ? `, ${offers} en oferta` : ''}.`);
}

// Vincular de una vez los productos con Tottus: la app propone el más parecido y la persona confirma.
async function bulkTottus() {
  const s = store.getState();
  const todo = s.items.filter((it) => !linkOf(it, 'Tottus')).sort((a, b) => (isOnList(a) ? 0 : 1) - (isOnList(b) ? 0 : 1)).slice(0, 60);
  if (!todo.length) return toast('Todos tus productos ya están vinculados con Tottus.');
  const found = [];
  let n = 0;
  for (const it of todo) {
    $('#sync').textContent = `Buscando en Tottus ${++n}/${todo.length}…`;
    const res = await tottusSearch(tokens(it.name).slice(0, 4).join(' ') || it.name, 12).catch(() => []);
    const m = bestMatch(it.name, res);
    if (m) found.push({ item: it, t: m.item, score: m.score });
  }
  $('#sync').textContent = '';
  ui.bulkTottus = found;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Vincular con Tottus</h2>
    <p class="hint">Encontré ${found.length} de ${todo.length} productos. Desmarca los que no sean el mismo producto.</p>
    ${found.map((f, i) => `<label class="receipt-row">
      <input type="checkbox" name="bt:${i}"${f.score >= 0.75 ? ' checked' : ''}>
      ${f.t.img ? `<img src="${esc(f.t.img)}" alt="">` : ''}
      <div class="info"><div class="name wrap">${esc(f.t.name)}</div><div class="meta">Tuyo: ${esc(f.item.name)} · ${formatCLP(f.t.price)}</div></div>
    </label>`).join('') || '<p class="empty">No encontré coincidencias claras.</p>'}
    <p class="hint">Datos e imágenes: Tottus.cl</p>
    <div class="row actions">
      <button type="button" data-action="close-editor">Cancelar</button>
      ${found.length ? '<button type="button" class="primary" data-action="bulk-tottus-apply">Vincular marcados</button>' : ''}
    </div>
  </form>`;
  if (!editor.open) editor.showModal();
}

async function applyBulkTottus() {
  const list = ui.bulkTottus || [];
  const chosen = list.filter((f, i) => editor.querySelector(`[name="bt:${i}"]`)?.checked);
  editor.close();
  const rows = [];
  for (const f of chosen) {
    const cur = store.getState().items.find((x) => x.id === f.item.id);
    if (!cur) continue;
    await update(cur.id, { meta: withLink(cur, 'Tottus', { id: f.t.id, url: f.t.url, name: f.t.name }) });
    rows.push({ item_id: cur.id, chain: 'Tottus', price: f.t.price, regular_price: f.t.list, source: 'tottus' });
  }
  if (rows.length) await store.setPrices(rows);
  toast(`${rows.length} productos vinculados con Tottus`);
}

// ---------- Boletas, facturas y órdenes de compra ----------
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error('No se pudo cargar el lector. Revisa la conexión.'));
    document.head.appendChild(el);
  });
}

// OCR con palabras y su confianza (para descartar lo que leyó mal).
async function ocrWords(source, worker) {
  const { data } = await worker.recognize(source, {}, { text: true, blocks: true });
  const words = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) words.push({ text: w.text, confidence: w.confidence });
  if (!words.length && data.text) for (const t of data.text.split(/\s+/)) words.push({ text: t, confidence: data.confidence ?? 70 });
  return { text: data.text || '', words };
}

async function ocrImage(source) {
  if (!window.Tesseract) await loadScript(TESSERACT);
  const worker = await window.Tesseract.createWorker('spa');
  try {
    const { data } = await worker.recognize(source);
    return data.text || '';
  } finally {
    await worker.terminate();
  }
}

async function pdfText(file) {
  const pdfjs = await import(PDFJS + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const rows = new Map();
    for (const item of content.items) {
      if (!item.str || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] / 3) * 3;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push(item);
    }
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, items]) => items.sort((a, b) => a.transform[4] - b.transform[4]).map((i) => i.str).join(' '));
    let text = lines.join('\n');
    if (text.replace(/\s/g, '').length < 20) {
      // PDF escaneado: se dibuja la página y se lee como foto.
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      text = await ocrImage(canvas);
    }
    pages.push(text);
  }
  return pages.join('\n');
}

async function readReceipt(file) {
  $('#sync').textContent = 'Leyendo la boleta… (la primera vez tarda más)';
  try {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const text = isPdf ? await pdfText(file) : await ocrImage(file);
    $('#sync').textContent = '';
    await importReceiptText(text);
  } catch (e) {
    $('#sync').textContent = '';
    showError(e);
  }
}

// Cada línea se busca por su código de barras (despensa, tus compras, lista base, Open Food Facts)
// y, si no aparece, por el nombre en Jumbo. La revisión muestra foto, nombre encontrado y qué tan seguro es.
async function resolveLine(l, s, mine, cat) {
  const code = l.code && !/^2\d{12}$/.test(l.code) ? normalizeBarcode(l.code) : null;
  if (code) {
    const p = s.items.find((x) => normalizeBarcode(x.barcode) === code);
    if (p) return { kind: 'pantry', id: p.id, name: p.name, img: p.image_url, conf: 1, how: 'Ya en tu despensa' };
    const m = mine.find((x) => x.ean === code);
    if (m) return { kind: 'mine', p: m, name: m.name, img: m.img, conf: 1, how: 'Tus compras, por código' };
    const c = catalogByBarcode(cat, code);
    if (c) return { kind: 'jumbo', p: c, name: c.name, img: imageAt(c.img, 250), conf: 1, how: 'Lista base, por código' };
  }
  const byName = bestMatch(l.name, s.items, (x) => x.name, 0.7);
  if (byName) return { kind: 'pantry', id: byName.item.id, name: byName.item.name, img: byName.item.image_url, conf: byName.score, how: 'Parecido en tu despensa' };
  if (l.code && /^2\d{12}$/.test(l.code)) {
    const m = mine.find((x) => x.ean === l.code);
    if (m) return { kind: 'mine', p: m, name: m.name, img: m.img, conf: 0.95, how: 'Tus compras, por código de la tienda' };
  }
  const mm = bestMatch(l.name, mine, (x) => x.name, 0.7);
  if (mm) return { kind: 'mine', p: mm.item, name: mm.item.name, img: mm.item.img, conf: mm.score * 0.95, how: 'Parecido en tus compras' };
  if (code) {
    try {
      const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,product_name_es,brands,quantity,image_front_url`);
      const j = await r.json();
      const pr = j && j.product;
      const nm = pr && (pr.product_name_es || pr.product_name);
      if (nm) return { kind: 'off', name: [nm, (pr.brands || '').split(',')[0], pr.quantity].filter(Boolean).join(' ').trim(), img: pr.image_front_url || null, code, conf: 0.85, how: 'Open Food Facts, por código' };
    } catch { /* sin conexión */ }
  }
  const res = await jumboSearch(l.name, 10).catch(() => []);
  const jm = bestMatch(l.name, res, (x) => x.name, 0.55);
  if (jm) return { kind: 'jumbo', p: jm.item, name: jm.item.name, img: imageAt(jm.item.img, 250), conf: jm.score * 0.85, how: 'Parecido en Jumbo' };
  return { kind: 'new', name: l.name, img: null, code, conf: 0.3, how: 'No lo encontré: revisa el nombre' };
}

async function importReceiptText(text) {
  const s = store.getState();
  const [cat, mine] = await Promise.all([loadCatalog(), loadMine()]);
  const lines = parseReceiptText(text).filter((l) => l.name && l.name.trim().length >= 3);
  ui.receiptChain = detectReceiptChain(text);
  editor.innerHTML = `<form method="dialog" data-form="none"><h2>Leyendo la boleta</h2>
    <div class="progress"><i style="width:0%" data-prog></i></div><p class="hint" data-prog-text>${lines.length} productos encontrados. Buscando cada uno…</p></form>`;
  if (!editor.open) editor.showModal();
  const resolved = [];
  for (let i = 0; i < lines.length; i++) {
    resolved.push({ ...lines[i], m: await resolveLine(lines[i], s, mine, cat) });
    const bar = editor.querySelector('[data-prog]');
    if (!bar) return; // la persona cerró la ventana
    bar.style.width = Math.round(((i + 1) / lines.length) * 100) + '%';
    editor.querySelector('[data-prog-text]').textContent = `Buscando ${i + 1} de ${lines.length}…`;
  }
  // Alternativas para las dudosas: lo más parecido de tu despensa, tus compras y Jumbo.
  for (const r of resolved) {
    if (r.m.conf >= 0.8) continue;
    const opts = [];
    const push = (o) => { if (o && o.name && !opts.some((x) => x.name.toLowerCase() === o.name.toLowerCase())) opts.push(o); };
    push(r.m.kind !== 'new' ? r.m : null);
    for (const o of classifyLine(r, s.items).options.slice(0, 2)) push({ kind: 'pantry', id: o.id, name: o.name, img: o.image_url, conf: o.score, how: 'En tu despensa' });
    for (const o of classifyLine(r, mine).options.slice(0, 2)) push({ kind: 'mine', p: o, name: o.name, img: o.img, conf: o.score, how: 'Tus compras' });
    for (const g of genericSearch(r.name, 1)) push({ kind: 'generic', p: g, name: g.name, img: null, conf: 0.6, how: 'Sin marca' });
    r.alts = opts.slice(0, 4);
  }
  const pending = {
    id: Date.now().toString(36), date: receiptDate(text), chain: ui.receiptChain || '', total: receiptTotalFromText(text),
    lines: resolved.map((r) => ({ name: r.name, code: r.code || null, qty: r.qty, price: r.price, weighed: r.weighed,
      m: compactMatch(r.m), alts: (r.alts || []).map(compactMatch), decided: r.m.conf >= 0.8, doubt: r.m.conf < 0.8 })),
  };
  await savePendingReceipt(pending);
  editor.close();
  return nextReceiptStep();
}

// La coincidencia guarda solo lo necesario para crear el producto después (sin catálogos completos).
function compactMatch(m) {
  if (!m) return null;
  const out = { kind: m.kind, name: m.name, img: m.img || null, conf: m.conf || 0, how: m.how || '' };
  if (m.id) out.id = m.id;
  if (m.code) out.code = m.code;
  if (m.p) out.p = m.kind === 'jumbo' ? { slug: m.p.slug, name: m.p.name, brand: m.p.brand, img: m.p.img, cat: m.p.cat } : m.p;
  return out;
}
function receiptDate(text) {
  const m = String(text).match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|\d{2})\b/);
  if (m) {
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    const d = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    if (!Number.isNaN(Date.parse(d)) && d <= new Date().toISOString().slice(0, 10)) return d;
  }
  return new Date().toISOString().slice(0, 10);
}
function receiptTotalFromText(text) {
  const m = String(text).match(/\btotal\b(?!\s*(?:ahorro|descuento|dcto|items|art))[^\d\n]{0,20}\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d{3,7})/i);
  return m ? Number(m[1].replace(/[.,]/g, '')) : null;
}

const PENDING_FILE = 'boleta-pendiente.json';
async function loadPendingReceipt() {
  if (ui.pendingReceipt !== undefined) return ui.pendingReceipt;
  ui.pendingReceipt = (store.privateJson ? await store.privateJson(PENDING_FILE).catch(() => null) : null) || null;
  return ui.pendingReceipt;
}
async function savePendingReceipt(r) {
  ui.pendingReceipt = r;
  if (store.savePrivateJson) await store.savePrivateJson(PENDING_FILE, r || {}).catch(() => {});
  renderFabAlerts();
}
function receiptState(r) {
  if (!r || !Array.isArray(r.lines) || !r.lines.length) return null;
  return r.lines.some((l) => !l.decided) ? 'dudas' : 'aprobar';
}

// Aviso rojo bajo el ＋ mientras queda una boleta a medias.
function renderFabAlerts() {
  const box = $('#fab-alerts');
  if (!box) return;
  const st = receiptState(ui.pendingReceipt);
  const req = (ui.joinRequests || []).length;
  const items = [];
  if (st === 'dudas') items.push(`<button type="button" class="fab-alert" data-action="receipt-continue">Productos pendientes de agregar (${ui.pendingReceipt.lines.filter((l) => !l.decided).length})</button>`);
  if (st === 'aprobar') items.push('<button type="button" class="fab-alert" data-action="receipt-continue">Pendiente productos de boleta por aprobar</button>');
  if (req) items.push(`<button type="button" class="fab-alert" data-action="goto-requests">${req === 1 ? '1 persona pide' : req + ' personas piden'} unirse a tu hogar</button>`);
  box.innerHTML = items.join('');
  box.hidden = !items.length || $('#fab').hidden;
}

function nextReceiptStep() {
  const r = ui.pendingReceipt;
  const st = receiptState(r);
  if (!st) return toast('No hay boletas pendientes');
  if (st === 'dudas') return openReceiptDoubt(r.lines.findIndex((l) => !l.decided));
  return openReceiptReview();
}

function openReceiptDoubt(i) {
  const r = ui.pendingReceipt;
  const l = r.lines[i];
  const isDoubt = (x) => x.doubt || (x.doubt === undefined && x.m.conf < 0.8);
  const total = Math.max(1, r.lines.filter(isDoubt).length);
  const n = Math.max(1, r.lines.slice(0, i + 1).filter(isDoubt).length);
  const alts = l.alts && l.alts.length ? l.alts : [];
  editor.innerHTML = `<form method="dialog" data-form="none" class="doubt">
    <h2>${ui.editLine ? 'Cambiar producto' : `Producto dudoso ${n} de ${total}`}</h2>
    <p class="doubt-line">En la boleta dice <b>${esc(l.name)}</b>${l.qty > 1 ? ` · ${esc(l.qty)} unidades` : ''}${l.price ? ` · ${formatCLP(l.price)}` : ''}</p>
    <p class="hint">¿Cuál de estos es?</p>
    ${alts.map((o, k) => `<button type="button" class="result-row pick" data-action="doubt-pick" data-index="${i}" data-alt="${k}">
        ${o.img ? `<img src="${esc(o.img)}" alt="">` : '<span class="emoji small">🧾</span>'}
        <span class="info"><span class="name wrap">${esc(o.name)}</span><span class="meta">${esc(o.how)}${o.conf ? ` · ${Math.round(o.conf * 100)}% parecido` : ''}</span></span></button>`).join('')
      || '<p class="empty">No encontré nada parecido.</p>'}
    <h3>Otro producto</h3>
    <div class="addbar"><input name="doubt-q" autocomplete="off" placeholder="Buscar, pegar un enlace o escribir el nombre" value="${esc(l.name)}">
      <button type="button" data-action="doubt-search" data-index="${i}">Buscar</button></div>
    <div data-doubt-results></div>
    <div class="row actions">
      <button type="button" data-action="doubt-manual" data-index="${i}">Usar el nombre escrito</button>
      <button type="button" class="danger" data-action="doubt-skip" data-index="${i}">No agregar</button>
    </div>
    <p class="hint">Puedes cerrar y seguir después: queda el aviso bajo el ＋.</p>
  </form>`;
  if (!editor.open) editor.showModal();
}
async function doubtSearch(i) {
  const q = String(editor.querySelector('[name="doubt-q"]').value || '').trim();
  const box = editor.querySelector('[data-doubt-results]');
  if (!q || !box) return;
  if (/^https?:\/\//.test(q)) {
    box.innerHTML = '<p class="hint">Leyendo la página…</p>';
    const page = await readStorePage(q).catch((e) => ({ error: e.message }));
    ui.doubtResults = page && page.name ? [{ kind: 'page', name: page.name, img: (page.images || [])[0] || null, p: page, how: 'Enlace de la tienda' }] : [];
  } else {
    box.innerHTML = '<p class="hint">Buscando…</p>';
    const [mine, jumbo, tot] = await Promise.all([loadMine(), jumboSearch(q, 6).catch(() => []), tottusSearch(q, 6).catch(() => [])]);
    ui.doubtResults = [
      ...genericSearch(q, 2).map((g) => ({ kind: 'generic', p: g, name: g.name, img: null, how: 'Sin marca' })),
      ...filterByWords(mine, q).slice(0, 3).map((x) => ({ kind: 'mine', p: x, name: x.name, img: x.img, how: 'Tus compras' })),
      ...jumbo.slice(0, 4).map((x) => ({ kind: 'jumbo', p: x, name: x.name, img: imageAt(x.img, 250), how: 'Jumbo' })),
      ...tot.slice(0, 3).map((x) => ({ kind: 'tottus', p: x, name: x.name, img: x.img, how: 'Tottus' })),
    ];
  }
  if (!editor.querySelector('[data-doubt-results]')) return;
  box.innerHTML = ui.doubtResults.length ? ui.doubtResults.map((o, k) => `<button type="button" class="result-row pick" data-action="doubt-take" data-index="${i}" data-alt="${k}">
      ${o.img ? `<img src="${esc(o.img)}" alt="">` : '<span class="emoji small">🛒</span>'}<span class="info"><span class="name wrap">${esc(o.name)}</span><span class="meta">${esc(o.how)}</span></span></button>`).join('')
    : '<p class="empty">Nada con esas palabras. Puedes usar el nombre escrito.</p>';
}
async function decideLine(i, m, skip = false) {
  const r = ui.pendingReceipt;
  Object.assign(r.lines[i], { decided: true, skip, m: skip ? r.lines[i].m : compactMatch({ conf: 1, ...m }) });
  await savePendingReceipt(r);
  if (ui.editLine) { ui.editLine = false; return openReceiptReview(); }
  return nextReceiptStep();
}

function openReceiptReview() {
  const r = ui.pendingReceipt;
  const keep = r.lines.map((l, i) => ({ l, i })).filter((x) => !x.l.skip);
  const sum = keep.reduce((a, { l }) => a + (Number(l.price) || 0) * (l.weighed ? 1 : Number(l.qty) || 1), 0);
  editor.innerHTML = `<form method="dialog" data-form="receipt-approve">
    <h2>Lista de la boleta por aprobar</h2>
    <p class="hint">Nada se agrega hasta que apruebes. Toca Editar para cambiar un producto.</p>
    <div class="row">
      <label>Tienda <select name="chain"><option value="">Sin tienda</option>${CHAINS.map((c) => `<option${c === r.chain ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Fecha <input type="date" name="date" value="${esc(r.date)}"></label>
    </div>
    ${keep.map(({ l, i }) => `<div class="receipt-row">
        ${l.m.img ? `<img src="${esc(l.m.img)}" alt="">` : '<span class="emoji small">🧾</span>'}
        <div class="info"><div class="name wrap">${esc(l.m.name)}</div><div class="meta">${esc(l.qty)} × ${l.price ? formatCLP(l.price) : 'sin precio'} · ${esc(l.m.kind === 'pantry' ? 'ya en tu despensa' : 'nuevo')} · boleta: ${esc(l.name)}</div></div>
        <button type="button" data-action="receipt-edit" data-index="${i}">Editar</button>
      </div>`).join('') || '<p class="empty">No quedó ningún producto.</p>'}
    <p class="total-line"><span>Total de la lista</span><b>${formatCLP(sum)}</b></p>
    ${r.total && Math.abs(r.total - sum) > 50 ? `<p class="hint">La boleta dice ${formatCLP(r.total)}; la diferencia suele ser descuentos o productos que quitaste. En Gastos se guarda el total de la boleta.</p>` : ''}
    <div class="row actions">
      <button type="button" class="danger" data-action="receipt-discard">Descartar boleta</button>
      <button class="primary"${keep.length ? '' : ' disabled'}>Aprobar lista</button>
    </div>
  </form>`;
  if (!editor.open) editor.showModal();
}
function openReceiptEdit(i) {
  const l = ui.pendingReceipt.lines[i];
  editor.innerHTML = `<form method="dialog" data-form="receipt-line" data-index="${i}">
    <h2>Editar producto de la boleta</h2>
    <p class="hint">En la boleta: ${esc(l.name)}</p>
    <label>Producto <input name="name" value="${esc(l.m.name)}"></label>
    <div class="row"><label>Cantidad <input name="qty" type="number" min="1" step="1" value="${esc(l.qty)}" class="short"></label>
      <label>Precio unitario <input name="price" type="number" min="0" step="1" value="${esc(l.price || '')}" class="short"></label></div>
    <div class="row actions">
      <button type="button" data-action="receipt-change" data-index="${i}">Cambiar por otro producto</button>
      <button type="button" class="danger" data-action="receipt-remove" data-index="${i}">Quitar</button>
      <button class="primary">Listo</button>
    </div>
  </form>`;
  if (!editor.open) editor.showModal();
}
async function saveReceiptLine(form) {
  const i = Number(form.dataset.index);
  const l = ui.pendingReceipt.lines[i];
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  if (name && name !== l.m.name) l.m = { kind: 'new', name, img: null, conf: 1, how: 'Escrito a mano' };
  l.qty = Math.max(1, Number(fd.get('qty')) || 1);
  l.price = Math.round(Number(fd.get('price')) || 0) || null;
  await savePendingReceipt(ui.pendingReceipt);
  openReceiptReview();
}

async function approveReceipt(form) {
  const r = ui.pendingReceipt;
  const fd = new FormData(form);
  const chain = String(fd.get('chain') || '');
  const date = String(fd.get('date') || r.date);
  const s = store.getState();
  const news = [];
  const priced = [];
  let updated = 0;
  const lines = r.lines.filter((l) => !l.skip);
  for (const l of lines) {
    const m = l.m;
    const qty = Math.max(1, Number(l.qty) || 1);
    const pantry = m.kind === 'pantry' ? store.getState().items.find((x) => x.id === m.id) : bestMatch(m.name, s.items, (x) => x.name, 0.9)?.item;
    if (pantry) {
      await update(pantry.id, boughtPatch(pantry, qty), qty);
      if (chain && l.price) priced.push({ id: pantry.id, price: l.price });
      updated++;
      l.aisle = aisleOf(pantry);
      continue;
    }
    let item;
    if (m.kind === 'mine') item = itemFromMine(m.p);
    else if (m.kind === 'jumbo') item = itemFromJumbo(m.p);
    else if (m.kind === 'tottus') item = itemFromTottus(m.p);
    else if (m.kind === 'generic') item = itemFromGeneric(m.p);
    else if (m.kind === 'page') {
      const pg = m.p;
      item = { name: pg.name, section: guessSection(pg.name), level: 3, min_level: 1, image_url: (pg.images || [])[0] || null, note: pg.url, barcode: pg.gtin || null,
        meta: { images: pg.images || [], ingredients: pg.ingredients || null, nutrition: pg.nutrition ? nutritionFromTable(pg.nutrition, new URL(pg.url).hostname) : null } };
    } else {
      const section = guessSection(m.name);
      item = { name: m.name, section, emoji: guessEmoji(m.name, section), level: 3, min_level: 1, manual_list: false, image_url: m.img || null, barcode: m.code || l.code || null };
    }
    item.category = aisleOf(item);
    l.aisle = item.category;
    news.push({ item, price: l.price });
  }
  if (news.length) {
    await store.addItems(news.map((n) => n.item));
    if (chain) {
      const now = store.getState().items;
      for (const n of news) {
        const created = n.price && now.filter((x) => x.name === n.item.name).pop();
        if (created) priced.push({ id: created.id, price: n.price });
      }
    }
  }
  if (chain && priced.length && activeChains(store.getState()).includes(chain)) {
    await store.setPrices(priced.map((p) => ({ item_id: p.id, chain, price: p.price, regular_price: null, source: 'boleta' })));
  }
  // Gasto: la boleta completa queda en el historial del hogar.
  const g = await loadExpenses();
  g.receipts.push({ id: r.id, date, chain, total: r.total || null,
    lines: lines.map((l) => ({ name: l.m.name, qty: l.qty, price: l.price, weighed: Boolean(l.weighed), aisle: l.aisle || aisleOf({ name: l.m.name }) })) });
  await saveExpenses(g);
  await savePendingReceipt(null);
  editor.close();
  toast(`Boleta aprobada: ${updated} actualizados y ${news.length} nuevos. Gasto guardado.`);
  render();
}

// ---------- Gastos ----------
const EXPENSES_FILE = 'gastos.json';
async function loadExpenses() {
  if (ui.expenses) return ui.expenses;
  const g = store.privateJson ? await store.privateJson(EXPENSES_FILE).catch(() => null) : null;
  ui.expenses = g && Array.isArray(g.receipts) ? g : { receipts: [] };
  return ui.expenses;
}
async function saveExpenses(g) {
  ui.expenses = g;
  if (store.savePrivateJson) await store.savePrivateJson(EXPENSES_FILE, g);
}
function renderExpenses(s) {
  const g = ui.expenses;
  if (!g) { loadExpenses().then(() => { if (ui.tab === 'gastos') render(); }); return '<p class="hint">Cargando gastos…</p>'; }
  const now = monthKey(new Date().toISOString());
  const key = ui.month || now;
  const m = monthSpend(g.receipts, key);
  const avgs = [3, 6, 12].map((n) => ({ n, a: monthAverage(g.receipts, key, n) }));
  const cum = cumulative(g.receipts, key, ui.cumN || 3);
  const aisles = Object.entries(m.byAisle).sort((a, b) => b[1] - a[1]);
  const maxA = Math.max(1, ...aisles.map((x) => x[1]));
  const months = [...new Set(g.receipts.map((r) => monthKey(r.date)).concat([now, key]))].sort().reverse();
  const isFirstDays = new Date().getDate() <= 3 && key === now;
  return `
    ${isFirstDays && monthSpend(g.receipts, shiftMonth(now, -1)).receipts.length ? `<section class="card summary-month">
      <h2>Resumen de ${esc(monthLabel(shiftMonth(now, -1)))}</h2>
      <p>${esc(monthSummaryText(g.receipts, shiftMonth(now, -1), s.household.name)).replace(/\n/g, '<br>')}</p>
    </section>` : ''}
    <section class="card month-head">
      <div class="row month-nav">
        <button type="button" data-action="month" data-value="${esc(shiftMonth(key, -1))}" aria-label="Mes anterior">‹</button>
        <select data-input="month">${months.map((k) => `<option value="${k}"${k === key ? ' selected' : ''}>${esc(monthLabel(k))}</option>`).join('')}</select>
        <button type="button" data-action="month" data-value="${esc(shiftMonth(key, 1))}" aria-label="Mes siguiente"${key >= now ? ' disabled' : ''}>›</button>
      </div>
      <p class="big-number">${formatCLP(m.total)}</p>
      <p class="meta">${m.receipts.length} ${m.receipts.length === 1 ? 'boleta' : 'boletas'} en ${esc(monthLabel(key))}${key === now ? ' (mes en curso)' : ''}</p>
    </section>
    <section class="card">
      <h2>Promedios mensuales</h2>
      <div class="stats three">${avgs.map(({ n, a }) => `<div class="stat"><b>${a ? formatCLP(a.avg) : '—'}</b><span>${n} meses${a && a.months < n ? ` (hay ${a.months})` : ''}</span></div>`).join('')}</div>
      <div class="row"><span>Acumulado de</span>
        <select data-input="cum-n">${[1, 2, 3, 6, 12].map((n) => `<option value="${n}"${(ui.cumN || 3) === n ? ' selected' : ''}>${n} ${n === 1 ? 'mes' : 'meses'}</option>`).join('')}</select>
        <b>${formatCLP(cum.total)}</b></div>
    </section>
    <section class="card">
      <h2>Por tipo de producto</h2>
      ${aisles.length ? aisles.map(([a, v]) => `<div class="bar-line"><span>${esc((AISLES.find((x) => x.name === a) || { emoji: '📦' }).emoji)} ${esc(a)}</span><b>${formatCLP(v)}</b><i style="width:${Math.round((v / maxA) * 100)}%"></i></div>`).join('') : '<p class="empty">Sin boletas este mes.</p>'}
    </section>
    <section class="card">
      <h2>Boletas</h2>
      <div class="scroll">${m.receipts.slice().sort((a, b) => b.date.localeCompare(a.date)).map((r) => `<details class="receipt-day"><summary><span>${esc(r.date.split('-').reverse().join('/'))} · ${esc(r.chain || 'Sin tienda')}</span><b>${formatCLP(receiptTotal(r))}</b></summary>
        ${(r.lines || []).map((l) => `<div class="total-line"><span>${esc(l.name)} ×${esc(l.qty)}</span><span>${l.price ? formatCLP(l.price * (l.weighed ? 1 : l.qty)) : '—'}</span></div>`).join('')}
        <div class="row"><button type="button" class="danger small" data-action="expense-delete" data-id="${esc(r.id)}">Borrar boleta del historial</button></div></details>`).join('') || '<p class="empty">Aprueba una boleta (＋ → Boleta o pedido) y aparece aquí.</p>'}</div>
    </section>
    <section class="card"><h2>Nutrición de la despensa</h2>${nutritionReport(s)}</section>`;
}
function nutritionReport(s) {
  const h = householdNutrition(s.items);
  if (!h.food) return '<p class="empty">Agrega alimentos para ver esta evaluación.</p>';
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
  return `<p>${h.food} alimentos; ${h.fresh} frescos o mínimamente procesados (frutas, verduras, pescados, frutos secos), ${pct(h.fresh, h.food)}%.</p>
    <p>De los ${h.withData} con tabla nutricional del propio producto, ${h.flagged} llevarían algún sello ALTO EN: ${Object.entries(h.byKind).filter(([, v]) => v).map(([k, v]) => `${v} en ${k}`).join(', ') || 'ninguno'}.</p>
    ${h.examples.length ? `<p class="hint">Por ejemplo: ${h.examples.map((x) => `${esc(x.name)} (${esc(x.s.join(', '))})`).join('; ')}.</p>` : ''}
    <p class="hint">Evaluación preliminar: cuenta productos, no cantidades consumidas. Sellos según los límites de la Ley 20.606 por 100 g o 100 ml.</p>`;
}

// ---------- Solicitudes para unirse ----------
async function refreshJoinRequests() {
  if (!store.joinRequests) return;
  ui.joinRequests = await store.joinRequests().catch(() => []);
  renderFabAlerts();
}
function joinRequestsBlock() {
  const list = ui.joinRequests || [];
  if (!list.length) return '';
  return `<section class="card" id="requests"><h2>Piden unirse a tu hogar</h2>
    ${list.map((r) => `<div class="total-line"><span>${esc(r.display_name || 'Sin nombre')}<br><small class="meta">${esc(r.email || '')}</small></span>
      <span class="row"><button type="button" data-action="join-answer" data-user="${esc(r.user_id)}" data-ok="0">Rechazar</button><button type="button" class="primary" data-action="join-answer" data-user="${esc(r.user_id)}" data-ok="1">Aprobar</button></span></div>`).join('')}
    <p class="hint">Solo entra quien apruebes. Sin aprobación no ve nada de tu despensa.</p></section>`;
}

// ---------- Dictado por voz ----------
function openVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  editor.innerHTML = `<form method="dialog" data-form="voice">
    <h2>Dictar productos</h2>
    <p class="hint">Di por ejemplo: «dos leches, un kilo de papas y una docena de huevos».</p>
    ${SR ? '<button type="button" class="primary big" data-action="voice-start">🎙️ Hablar</button>' : '<p class="hint warn">Este navegador no deja dictar desde la página. Toca el cuadro de abajo y usa el micrófono del teclado.</p>'}
    <textarea name="spoken" rows="3" placeholder="Lo que digas aparece aquí; también puedes escribir"></textarea>
    <div class="row actions"><button type="button" data-action="close-editor">Cancelar</button><button class="primary">Revisar</button></div>
    <div data-voice-list></div>
  </form>`;
  if (!editor.open) editor.showModal();
}
function startVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  const ta = editor.querySelector('[name="spoken"]');
  const btn = editor.querySelector('[data-action="voice-start"]');
  const rec = new SR();
  rec.lang = 'es-CL';
  rec.interimResults = true;
  rec.continuous = false;
  const base = ta.value ? ta.value + ', ' : '';
  rec.onresult = (e) => { ta.value = base + Array.from(e.results).map((x) => x[0].transcript).join(' '); };
  rec.onend = () => { if (btn) btn.textContent = '🎙️ Hablar de nuevo'; if (ta.value.trim()) reviewVoice(ta.value); };
  rec.onerror = (e) => toast(e.error === 'not-allowed' ? 'Permite el micrófono para dictar' : 'No te escuché bien, intenta de nuevo');
  btn.textContent = '● Escuchando…';
  rec.start();
}
async function reviewVoice(text) {
  const list = parseSpoken(text);
  const box = editor.querySelector('[data-voice-list]');
  if (!box) return;
  const s = store.getState();
  const mine = await loadMine();
  ui.voice = list.map((x) => {
    const inPantry = bestMatch(x.query || x.name, s.items, (it) => it.name, 0.6);
    const gen = genericSearch(x.query || x.name, 1)[0];
    const fromMine = !inPantry && filterByWords(mine, x.query || x.name)[0];
    return { ...x, pantry: inPantry && inPantry.item, gen, mine: fromMine };
  });
  box.innerHTML = ui.voice.length ? `<h3>Entendí</h3>${ui.voice.map((v, i) => `<div class="receipt-row">
      <input type="checkbox" name="v-use:${i}" checked aria-label="Agregar">
      <div class="info"><input name="v-name:${i}" value="${esc(v.pantry ? v.pantry.name : v.mine ? v.mine.name : v.gen ? v.gen.name : v.name)}">
        <div class="meta">${v.pantry ? 'Ya está en tu despensa: se suma la compra' : v.mine ? 'De tus compras' : v.gen ? 'Sin marca' : 'Nuevo'}${v.unit ? ' · ' + esc(v.unit) : ''}</div></div>
      <input name="v-qty:${i}" type="number" min="1" step="any" value="${esc(v.qty)}" class="qty-in" aria-label="Cantidad">
    </div>`).join('')}<div class="row actions"><button type="button" class="primary" data-action="voice-add">Agregar a la despensa</button></div>`
    : '<p class="empty">No entendí productos. Prueba de nuevo, separándolos con «y» o pausas.</p>';
}
async function addVoice() {
  const s = store.getState();
  let added = 0; let bumped = 0;
  for (let i = 0; i < (ui.voice || []).length; i++) {
    const use = editor.querySelector(`[name="v-use:${i}"]`);
    if (!use || !use.checked) continue;
    const v = ui.voice[i];
    const name = editor.querySelector(`[name="v-name:${i}"]`).value.trim();
    const qty = Number(editor.querySelector(`[name="v-qty:${i}"]`).value) || 1;
    // "una docena de huevos" viene en unidades; "dos leches" en envases.
    const inUnits = v.unit === 'un';
    if (v.pantry && name === v.pantry.name) {
      const pack = packOf(v.pantry) > 1 ? packOf(v.pantry) : packFromName(v.pantry);
      const patch = unitsPatch(v.pantry, inUnits ? { packs: qty / pack, perPack: pack } : { packs: qty, perPack: pack });
      await update(v.pantry.id, patch, qty);
      bumped++;
      continue;
    }
    let item = v.mine && name === v.mine.name ? itemFromMine(v.mine) : v.gen && name === v.gen.name ? itemFromGeneric(v.gen) : null;
    if (!item) { const section = guessSection(name); item = { name, section, emoji: guessEmoji(name, section), level: 3, min_level: 1 }; }
    item.category = aisleOf(item);
    const pack = packFromName(item);
    item.meta = { ...(item.meta || {}), ...(pack > 1 ? { pack } : {}) };
    item.quantity = inUnits ? qty : qty * pack;
    item.unit = 'un';
    await store.addItem(item);
    added++;
  }
  editor.close();
  toast(`${added} agregados${bumped ? ` y ${bumped} sumados` : ''}`);
}

// ---------- Cómo usar la app ----------
const HELP = [
  ['🏠', 'Inicio', 'Muestra lo que hay que comprar ya, lo que se acabará pronto y lo que tiene suficiente. Toca una cifra para ir a esa lista. Arriba aparecen los productos que cambian de alerta en los próximos días y las ofertas de lo que falta.'],
  ['➕', 'Agregar productos (botón ＋)', 'Elige cómo: buscar en supermercados (incluye frutas y verduras sin marca), código de barras, código QR, foto del producto, dictar por voz, «Lo que compras» o una boleta. Escribir a mano queda al final, para cuando lo demás no encuentra el producto. Si pegas el enlace de un producto de cualquier tienda, la app lee su nombre, fotos e ingredientes.'],
  ['📋', 'Ficha de un producto', 'Toca cualquier producto. Arriba ves sus fechas de vencimiento; las fotos se deslizan y la segunda es la información nutricional. Debajo: cuánto queda, unidades (compré, por envase, total), cada cuánto lo usan, importancia, alertas, precios y tiendas.'],
  ['📅', 'Vencimientos', 'En la ficha, «Agregar fecha de vencimiento». Si tienes unidades con fechas distintas, agrega una fila por fecha. Al usar unidades se descuentan primero las que vencen antes. Los productos por vencer se marcan en Inicio y en la Despensa.'],
  ['🔢', 'Cantidades', 'Toca la etiqueta de cantidad de un producto (Lleno, Medio, x3) para bajarla de a una sin abrir la ficha. En la ficha puedes sumar una compra o fijar el total de unidades.'],
  ['🥫', 'Despensa', 'Todos los productos, por tipo (como los pasillos del supermercado), por lugar de la casa o todo junto. El buscador de arriba filtra por nombre.'],
  ['🛒', 'Lista de compras', 'Se arma sola con lo que se acaba, ordenada por pasillo. Puedes agregar algo a mano. Al comprar, marca cada producto y queda como Lleno.'],
  ['🏷️', 'Ofertas', 'Muestra los productos de la lista que están más baratos en tus supermercados y cuánto saldría la compra en cada uno.'],
  ['🧾', 'Boletas', 'En ＋ → «Boleta o pedido», sube una foto o el PDF. La app pregunta uno a uno los productos que no reconoce, luego muestra una lista para revisar con «Editar» y nada se agrega hasta tocar «Aprobar lista». Si dejas una a medias, aparece un aviso rojo bajo el ＋.'],
  ['💳', 'Gastos', 'Cada boleta aprobada suma al mes. Ves el total del mes, el gasto por tipo de producto, promedios de 3, 6 y 12 meses y el acumulado. El día 1 aparece el resumen del mes anterior.'],
  ['👥', 'Compartir', 'Los cambios de una persona aparecen al instante en el teléfono de la otra. Para sumar a alguien: Ajustes → «Compartir invitación»; esa persona entra con su cuenta, pone el código y alguien del hogar la aprueba en Ajustes.'],
  ['⚙️', 'Ajustes', 'Tus supermercados, tema claro u oscuro, diseño, vista de los productos y cada cuánto avisar antes de que algo se acabe.'],
];
function openHelp() {
  editor.innerHTML = `<form method="dialog" data-form="none" class="help">
    <h2>Cómo usar la despensa</h2>
    <p class="hint">Toca cada parte para ver qué hacer.</p>
    ${HELP.map(([ico, title, text], i) => `<details${i === 0 ? ' open' : ''}><summary><span class="help-ico">${ico}</span> ${esc(title)}</summary><p>${esc(text)}</p></details>`).join('')}
    <div class="row actions"><button type="button" class="primary" data-action="close-editor">Entendido</button></div>
  </form>`;
  if (!editor.open) editor.showModal();
}

// ---------- Diseños ----------
const DESIGNS = [
  ['clasico', 'Clásico', 'Verde, tarjetas blancas'],
  ['calido', 'Cálido', 'Crema y terracota, más redondeado'],
  ['nitido', 'Nítido', 'Blanco y negro, letra grande, alto contraste'],
  ['pasillo', 'Pasillo', 'Cada tipo de producto con su color'],
];
function applyDesign(d) {
  ui.design = d;
  localStorage.setItem('despensa-diseno', d);
  document.documentElement.dataset.design = d;
}

async function nextReceiptStepAsync() { await loadPendingReceipt(); return nextReceiptStep(); }

async function applyReceipt(form) {
  const s = store.getState();
  const fd = new FormData(form);
  const chain = String(fd.get('chain') || '');
  const news = [];
  const priced = [];
  let updated = 0;
  for (let i = 0; i < ui.receipt.length; i++) {
    if (fd.get('use:' + i) !== 'on') continue;
    const r = ui.receipt[i];
    const name = String(fd.get('name:' + i) || '').trim();
    if (!name) continue;
    const qty = Math.max(1, Number(fd.get('qty:' + i)) || 1);
    const unit = Math.round(Number(fd.get('price:' + i)) || 0);
    let m = r.m;
    if (name !== m.name) {
      const p = bestMatch(name, s.items, (x) => x.name, 0.7);
      m = p ? { kind: 'pantry', id: p.item.id } : { kind: 'new', code: m.code };
    }
    const pantry = m.kind === 'pantry' ? store.getState().items.find((x) => x.id === m.id) : null;
    if (pantry) {
      await update(pantry.id, boughtPatch(pantry, qty), qty);
      if (chain && unit) priced.push({ id: pantry.id, price: unit });
      updated++;
      continue;
    }
    let item;
    if (m.kind === 'mine') item = itemFromMine(m.p);
    else if (m.kind === 'jumbo') item = itemFromJumbo(m.p);
    else {
      const section = guessSection(name);
      item = { name, section, category: guessCategory(section), emoji: guessEmoji(name, section), level: 3, min_level: 1, manual_list: false, image_url: m.img || null, barcode: m.code || null };
    }
    news.push({ item, price: unit });
  }
  if (news.length) {
    await store.addItems(news.map((n) => n.item));
    if (chain) {
      const now = store.getState().items;
      for (const n of news) {
        const created = n.price && now.filter((x) => x.name === n.item.name).pop();
        if (created) priced.push({ id: created.id, price: n.price });
      }
    }
  }
  if (chain && priced.length) await store.setPrices(priced.map((p) => ({ item_id: p.id, chain, price: p.price, regular_price: null, source: 'boleta' })));
  toast(`Boleta: ${updated} actualizados y ${news.length} nuevos${priced.length ? `, ${priced.length} precios de ${chain}` : ''}.`);
}

// ---------- Resumen semanal ----------
function openSummary() {
  const s = store.getState();
  const sum = weeklySummary(s.items, s.prices, activeChains(s));
  const names = (arr) => [...new Set(arr.map((x) => x.item.name))];
  const list = (title, arr) => `<h3>${title} <span class="count">${arr.length}</span></h3>${arr.length ? `<p>${arr.map(esc).join(', ')}</p>` : '<p class="empty">Nada.</p>'}`;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Resumen de los últimos 7 días</h2>
    ${list('Comprado', names(sum.bought))}
    ${list('Se acabó', names(sum.ranOut))}
    ${list('Vence pronto', sum.expiring.map((x) => `${x.item.name} (${x.st.label.toLowerCase()})`))}
    ${list('Se acabaría esta semana', sum.soon.map((x) => `${x.item.name} (~${Math.max(0, x.p.daysLeft)} d)`))}
    ${sum.priced ? `<p><b>Gasto estimado:</b> ${formatCLP(sum.spend)} <span class="hint">(${sum.priced} compras con precio anotado)</span></p>` : '<p class="hint">Anota precios para estimar el gasto.</p>'}
    <p class="hint">Se arma con lo que ambos marcan como comprado o agotado.</p>
    <div class="row actions">
      <button type="button" data-action="close-editor">Cerrar</button>
      <button type="button" class="primary" data-action="share-summary">Compartir</button>
    </div>
  </form>`;
  editor.showModal();
}

async function shareSummary() {
  const s = store.getState();
  const text = summaryText(weeklySummary(s.items, s.prices, activeChains(s)), s.household.name);
  if (navigator.share) {
    try { await navigator.share({ title: 'Resumen semanal', text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text); toast('Resumen copiado'); } catch { toast('No se pudo copiar el resumen'); }
}

// ---------- Recetas ----------
function openRecipes() {
  const s = store.getState();
  const r = matchRecipes(s.items);
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Recetas con lo que hay</h2>
    ${r.map((x) => `<details class="recipe${x.ready ? ' ready' : ''}">
      <summary><b>${esc(x.name)}</b> <span class="meta">${x.ready ? '✅ tienes todo' : `falta ${x.missing.map(esc).join(', ')}`}</span></summary>
      <p>${esc(x.steps)}</p>
      ${x.extras.length ? `<p class="hint">También tienes: ${x.extras.map(esc).join(', ')}.</p>` : ''}
      ${x.missing.length ? `<button type="button" data-action="recipe-missing" data-names="${esc(x.missing.join('|'))}">Agregar lo que falta a la lista</button>` : ''}
    </details>`).join('')}
    <p class="hint">Recetas caseras básicas; se cuentan solo los productos que no están agotados.</p>
    <div class="row actions"><button type="button" data-action="close-editor">Cerrar</button></div>
  </form>`;
  editor.showModal();
}

async function addMissing(names) {
  const s = store.getState();
  const plainName = (n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let added = 0;
  for (const n of names) {
    const existing = s.items.find((it) => plainName(it.name).includes(plainName(n)));
    if (existing) await update(existing.id, { manual_list: true });
    else {
      const name = n.charAt(0).toUpperCase() + n.slice(1);
      const section = guessSection(name);
      await store.addItem({ name, section, category: guessCategory(section), emoji: guessEmoji(name, section), level: 0, min_level: 1, manual_list: true });
    }
    added++;
  }
  toast(`${added} agregados a la lista de compras`);
}

// ---------- Escáner de código de barras ----------
let scanStop = null;
async function openScanner(mode = 'bar') {
  editor.innerHTML = `<form method="dialog" data-form="none" class="scanner">
    <h2>${mode === 'qr' ? 'Escanear código QR' : 'Escanear código de barras'}</h2>
    <video playsinline muted></video>
    <p class="hint" data-scan-msg>${mode === 'qr' ? 'Apunta la cámara al código QR.' : 'Apunta la cámara al código del envase.'}</p>
    <div class="addbar"><input name="manual-code" inputmode="numeric" placeholder="o escribe el número"><button type="button" data-action="scan-manual">Buscar</button></div>
  </form>`;
  editor.showModal();
  const video = editor.querySelector('video');
  const msg = editor.querySelector('[data-scan-msg]');
  try {
    if ('BarcodeDetector' in window) {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      await video.play();
      let alive = true;
      scanStop = () => { alive = false; stream.getTracks().forEach((t) => t.stop()); };
      const loop = async () => {
        if (!alive || !editor.open) return scanStop && scanStop();
        try {
          const codes = await det.detect(video);
          if (codes.length) { scanStop(); return onScanResult(codes[0].rawValue); }
        } catch { /* cuadro sin código */ }
        setTimeout(loop, 250);
      };
      loop();
    } else {
      if (!window.ZXing) await loadScript(ZXING);
      const reader = new window.ZXing.BrowserMultiFormatReader();
      scanStop = () => reader.reset();
      reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, video, (result) => {
        if (result) { scanStop(); onScanResult(result.getText()); }
      });
    }
  } catch (e) {
    msg.textContent = 'No se pudo abrir la cámara. Revisa el permiso de cámara del navegador, o escribe el número.';
  }
}

async function onBarcode(raw) {
  const code = normalizeBarcode(raw);
  if (scanStop) { scanStop(); scanStop = null; }
  if (!code) return toast('No reconocí ese código');
  const s = store.getState();
  const cat = await loadCatalog();
  const mine = s.items.find((it) => normalizeBarcode(it.barcode) === code)
    || s.items.find((it) => { const c = catalogByRef(cat, it.product_ref); return c && normalizeBarcode(c.gtin) === code; });
  if (mine) {
    editor.innerHTML = `<form method="dialog" data-form="none">
      <h2>${esc(mine.name)}</h2>
      <p class="meta">Ya está en tu despensa (código ${esc(code)}).</p>
      <div class="row actions">
        <button type="button" data-action="scan-detail" data-id="${esc(mine.id)}">Ver ficha</button>
        <button type="button" class="primary" data-action="scan-bought" data-id="${esc(mine.id)}">Lo compré</button>
      </div>
    </form>`;
    if (!editor.open) editor.showModal();
    return undefined;
  }
  const mineP = (await loadMine()).find((p) => p.ean === code);
  if (mineP) return act(() => addDirect(itemFromMine(mineP), [{ chain: mineP.src, price: mineP.price, list: mineP.list }]));
  const c = catalogByBarcode(cat, code);
  if (c) return act(() => addDirect({ ...itemFromJumbo(c), barcode: code }, [{ chain: 'Jumbo', price: c.price, list: c.list }]));
  // Open Food Facts: base de datos abierta de productos por código de barras.
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands,image_front_small_url,categories`);
    const j = await r.json();
    if (j && j.product && j.product.product_name) {
      const name = [j.product.product_name, (j.product.brands || '').split(',')[0]].filter(Boolean).join(' ').trim();
      const section = guessSection(name + ' ' + (j.product.categories || ''));
      return act(() => addDirect({ name, section, category: guessCategory(section), emoji: guessEmoji(name, section), level: 3, min_level: 1, manual_list: false, barcode: code, image_url: j.product.image_front_small_url || null, note: 'Datos: Open Food Facts' }));
    }
  } catch { /* sin conexión */ }
  toast('Código nuevo: escribe el nombre del producto');
  return openEditor(null, { barcode: code });
}

// ---------- Ofertas automáticas de Jumbo ----------
// Una vez al día, al abrir la app, actualiza los precios de los productos vinculados a Jumbo.
async function autoJumbo() {
  const s = store.getState();
  const chains = activeChains(s);
  if (!s.household || !AUTO_CHAINS.some((c) => chains.includes(c))) return;
  if (!s.items.some((it) => (it.product_ref && it.product_ref.startsWith('jumbo:')) || linkOf(it, 'Tottus'))) return;
  const last = Number(localStorage.getItem(AUTO_KEY) || 0);
  if (Date.now() - last < 20 * 3600 * 1000) return;
  localStorage.setItem(AUTO_KEY, String(Date.now()));
  try { await refreshJumboPrices(null, true); } catch { /* se intenta mañana */ }
}

function num(v) {
  return v === '' || v === null || v === undefined ? null : Number(v);
}

async function saveItem(form) {
  const s = store.getState();
  const fd = new FormData(form);
  const name = fd.get('name').trim();
  const section = fd.get('section');
  const item = {
    name,
    section,
    category: fd.get('category'),
    emoji: fd.get('emoji').trim() || guessEmoji(name, section),
    level: Number(fd.get('level')),
    min_level: Number(fd.get('min_level')),
    quantity: num(fd.get('quantity')),
    min_quantity: num(fd.get('min_quantity')),
    unit: fd.get('unit').trim() || null,
    manual_list: fd.get('manual_list') === 'on',
    note: (fd.get('note') || '').trim() || null,
    image_url: fd.get('image_url') || null,
    product_ref: fd.get('product_ref') || null,
    expires_on: fd.get('expires_on') || null,
    barcode: normalizeBarcode(fd.get('barcode')) || null,
  };
  let meta = {};
  try { meta = JSON.parse(fd.get('meta') || '{}') || {}; } catch { meta = {}; }
  const every = Math.round(Number(fd.get('every_days')) || 0);
  if (every > 0) meta.every_days = every; else delete meta.every_days;
  const imp = fd.get('importance');
  if (imp && imp !== 'normal') meta.importance = imp; else delete meta.importance;
  const pack = Math.round(Number(fd.get('pack')) || 0);
  if (pack > 1) meta.pack = pack; else delete meta.pack;
  const buy = Math.round(Number(fd.get('buy_packs')) || 0);
  const prevItem = form.dataset.id ? s.items.find((x) => x.id === form.dataset.id) : null;
  // Si no escribió el total, las unidades salen de los envases comprados.
  if (buy > 0 && (item.quantity === null || (prevItem && item.quantity === num(prevItem.quantity)))) {
    item.quantity = (item.quantity || 0) + buy * Math.max(1, pack);
    item.unit = item.unit || 'un';
    item.level = 3;
  }
  item.meta = meta;
  let id = form.dataset.id;
  if (id) {
    await update(id, item);
  } else {
    await store.addItem(item);
    const created = store.getState().items.filter((x) => x.name === name).pop();
    id = created && created.id;
  }
  if (id) {
    for (const c of activeChains(s)) {
      const price = fd.get('price:' + c);
      const regular = fd.get('regular:' + c);
      const old = s.prices.find((p) => p.item_id === id && p.chain === c);
      const changed = !old ? price !== '' : String(old.price) !== price || String(old.regular_price ?? '') !== regular;
      if (changed) await store.setPrice(id, c, price === '' ? null : price, regular);
    }
  }
}

// ---------- Eventos ----------

document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    ui.tab = tabBtn.dataset.tab;
    render();
    view.focus();
    return;
  }
  if (e.target.closest('#fab')) return openAddMenu();
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const id = el.dataset.id;
  const s = store.getState();
  const item = id ? s.items.find((x) => x.id === id) : null;
  switch (el.dataset.action) {
    case 'edit': return openEditor(id);
    case 'detail': return openDetail(id);
    case 'edit-from-detail': return openEditor(id);
    case 'zoom': return openZoom(el.dataset.src);
    case 'pick-result': return pickResult(el.dataset.kind, Number(el.dataset.index));
    case 'base-sec': {
      ui.baseSection = el.dataset.section;
      editor.querySelectorAll('[data-action="base-sec"]').forEach((b) => b.classList.toggle('on', b === el));
      return filterBase();
    }
    case 'jumbo-prices': return act(() => refreshJumboPrices());
    case 'open-summary': return openSummary();
    case 'share-summary': return shareSummary();
    case 'open-recipes': return openRecipes();
    case 'recipe-missing': return act(() => addMissing(el.dataset.names.split('|')));
    case 'scan': return openScanner('bar');
    case 'scan-qr': return openScanner('qr');
    case 'add-search': return openStoreSearch('');
    case 'voice': return openVoice();
    case 'voice-start': return startVoice();
    case 'voice-add': return act(addVoice);
    case 'units-add': return act(() => applyUnits(el.dataset.id, 'add'));
    case 'units-set': return act(() => applyUnits(el.dataset.id, 'set'));
    case 'nutri-manual': return openNutriManual(el.dataset.id);
    case 'group': ui.group = el.dataset.value; ui.aisle = ''; localStorage.setItem('despensa-agrupar', ui.group); return render();
    case 'aisle': ui.aisle = el.dataset.value; return render();
    case 'receipt-continue': return act(nextReceiptStepAsync);
    case 'goto-requests': ui.tab = 'ajustes'; render(); return setTimeout(() => $('#requests')?.scrollIntoView({ behavior: 'smooth' }), 50);
    case 'doubt-pick': return act(() => decideLine(Number(el.dataset.index), ui.pendingReceipt.lines[Number(el.dataset.index)].alts[Number(el.dataset.alt)]));
    case 'doubt-search': return act(() => doubtSearch(Number(el.dataset.index)));
    case 'doubt-take': return act(() => decideLine(Number(el.dataset.index), ui.doubtResults[Number(el.dataset.alt)]));
    case 'doubt-manual': {
      const name = String(editor.querySelector('[name="doubt-q"]').value || '').trim();
      if (!name || /^https?:/.test(name)) return toast('Escribe el nombre del producto');
      return act(() => decideLine(Number(el.dataset.index), { kind: 'new', name, img: null, how: 'Escrito a mano' }));
    }
    case 'doubt-skip': return act(() => decideLine(Number(el.dataset.index), null, true));
    case 'receipt-edit': return openReceiptEdit(Number(el.dataset.index));
    case 'receipt-change': ui.editLine = true; return openReceiptDoubt(Number(el.dataset.index));
    case 'receipt-remove': ui.pendingReceipt.lines[Number(el.dataset.index)].skip = true; return act(async () => { await savePendingReceipt(ui.pendingReceipt); openReceiptReview(); });
    case 'receipt-discard':
      if (!confirm('¿Descartar esta boleta? No se agrega nada.')) return undefined;
      return act(async () => { await savePendingReceipt(null); editor.close(); toast('Boleta descartada'); });
    case 'month': ui.month = el.dataset.value; return render();
    case 'expense-delete':
      if (!confirm('¿Borrar esta boleta del historial de gastos? Los productos de la despensa no cambian.')) return undefined;
      return act(async () => { const g = await loadExpenses(); g.receipts = g.receipts.filter((r) => r.id !== el.dataset.id); await saveExpenses(g); render(); });
    case 'join-answer': return act(async () => { await store.answerJoin(el.dataset.user, el.dataset.ok === '1'); await refreshJoinRequests(); toast(el.dataset.ok === '1' ? 'Aprobado: ya comparte la despensa' : 'Solicitud rechazada'); render(); });
    case 'design': applyDesign(el.dataset.value); return render();
    case 'help': return openHelp();
    case 'lot-add': return act(() => lotAction(el.dataset.id, 'add'));
    case 'lot-remove': return act(() => lotAction(el.dataset.id, 'remove', el.dataset.lot));
    case 'join-check': return act(async () => { await store.reload(); render(); if (!store.getState().household) toast('Todavía no te aprueban'); });
    case 'add-manual': return openEditor(null);
    case 'open-catalog': return openCatalogBase(s, await loadCatalog());
    case 'find-photos': return act(() => findPhotos());
    case 'theme': applyTheme(el.dataset.value); return render();
    case 'view': ui.view = el.dataset.view; localStorage.setItem('despensa-vista', ui.view); return render();
    case 'goto': { const t = document.getElementById(el.dataset.target); if (el.dataset.target === 'blk-ok' && !ui.showOk) { ui.showOk = true; render(); } (document.getElementById(el.dataset.target) || t)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return undefined; }
    case 'clear-search': ui.search = ''; return render();
    case 'search-stores': return openStoreSearch(el.dataset.q || '');
    case 'step-down': {
      const tracks = item.quantity !== null && item.quantity !== undefined && item.quantity !== '';
      const patch = tracks ? { quantity: Math.max(0, Number(item.quantity) - 1) } : { level: Number(item.level) === 0 ? 3 : Number(item.level) - 1 };
      if (tracks && patch.quantity === 0) patch.level = 0;
      return act(async () => { await update(id, patch); const now = store.getState().items.find((x) => x.id === id); toast(`${shortName(now)}: ${qtyLabel(now)}`); });
    }
    case 'importance': return act(async () => { await update(id, { meta: { ...(item.meta || {}), importance: el.dataset.value } }); openDetail(id); });
    case 'bought-detail': return act(async () => { const q = item.quantity !== null && item.quantity !== undefined && item.quantity !== '' ? 1 : null; await update(id, boughtPatch(item, q), 1); toast(`${item.name}: comprado`); openDetail(id); });
    case 'unlist': return act(async () => { await update(id, { manual_list: false, level: Math.max(2, Number(item.level)) }); openDetail(id); });
    case 'base-all': {
      const on = el.dataset.on === '1';
      editor.querySelectorAll('.base-row').forEach((r) => { if (!r.hidden) { const c = r.querySelector('input[name="base"]'); if (c) c.checked = on; } });
      const b = editor.querySelector('[data-base-count]');
      if (b) b.textContent = 'Agregar ' + editor.querySelectorAll('input[name="base"]:checked').length;
      return undefined;
    }
    case 'scan-manual': return onScanResult(editor.querySelector('[name="manual-code"]').value);
    case 'scan-bought': return act(async () => { editor.close(); await update(id, boughtPatch(item, null), 1); toast(`${item.name}: marcado como comprado`); });
    case 'scan-detail': return openDetail(id);
    case 'back-detail': return openDetail(id);
    case 'save-link': {
      const p = parseProductLink(String(editor.querySelector('[name="store-url"]')?.value || ''));
      if (!item || !p || !p.chain) return toast('Pega la dirección de la página del producto en Jumbo, Lider, Santa Isabel, Tottus, Unimarc, PedidosYa o Mercado Libre.');
      return act(async () => {
        const patch = { meta: withLink(item, p.chain, { url: p.url }) };
        if (p.gtin && !item.barcode) patch.barcode = p.gtin;
        await update(item.id, patch);
        toast(`Enlace de ${p.chain} guardado`);
        openDetail(item.id);
      });
    }
    case 'tottus-link': return openTottusLink(id);
    case 'tottus-pick': {
      const t = ui.tottusResults && ui.tottusResults[Number(el.dataset.index)];
      if (!t || !item) return undefined;
      return act(async () => { await linkTottus(item, t); toast(`Vinculado con Tottus: ${formatCLP(t.price)}`); openDetail(id); });
    }
    case 'suggest-add': return act(async () => { await update(id, { manual_list: true }); if (editor.open && editor.querySelector('.detail')) openDetail(id); });
    case 'bulk-tottus': return act(() => bulkTottus());
    case 'bulk-tottus-apply': return act(() => applyBulkTottus());
    case 'variant-switch':
    case 'variant-add': {
      const v = ui.variants && ui.variants[Number(el.dataset.index)];
      if (!v || !item) return undefined;
      const fromJ = itemFromJumbo({ ...v, section: item.section, category: item.category });
      if (el.dataset.action === 'variant-add') {
        editor.close();
        return openEditor(null, { ...fromJ, price: v.price, list: v.list });
      }
      return act(async () => {
        await update(id, { name: fromJ.name, image_url: fromJ.image_url, product_ref: fromJ.product_ref, note: fromJ.note, emoji: fromJ.emoji });
        if (v.price && activeChains(s).includes('Jumbo')) await store.setPrices([{ item_id: id, chain: 'Jumbo', price: v.price, regular_price: v.list > v.price ? v.list : null }]);
        toast('Formato cambiado');
        openDetail(id);
      });
    }
    case 'level': return act(async () => {
      await update(id, { level: Number(el.dataset.level) });
      if (editor.open && editor.querySelector('.detail')) openDetail(id);
    });
    case 'qty': {
      const q = Math.max(0, Number(item.quantity || 0) + Number(el.dataset.delta));
      const patch = { quantity: q };
      if (q === 0) patch.level = 0;
      else if (Number(item.level) === 0) patch.level = 3;
      return act(async () => { await update(id, patch); if (editor.open && editor.querySelector('.detail')) openDetail(id); });
    }
    case 'bought': {
      let qty = null;
      if (item.quantity !== null && item.quantity !== undefined) {
        const answer = prompt(`¿Cuántos ${item.unit || ''} de ${item.name} compraste?`, '1');
        if (answer === null) return;
        qty = Number(answer.replace(',', '.')) || 0;
      }
      return act(() => update(id, boughtPatch(item, qty), qty === null ? 1 : qty));
    }
    case 'toggle-ok': ui.showOk = !ui.showOk; return render();
    case 'section': ui.section = el.dataset.section; return render();
    case 'toggle-chain': {
      const chains = activeChains(s);
      const next = chains.includes(el.dataset.chain) ? chains.filter((c) => c !== el.dataset.chain) : chains.concat(el.dataset.chain);
      return act(() => store.setStores(CHAINS.filter((c) => next.includes(c))));
    }
    case 'share-code': {
      const text = `Únete a nuestra despensa "${s.household.name}" con el código ${s.household.join_code} en ${location.origin + location.pathname}`;
      if (navigator.share) return navigator.share({ title: 'Despensa', text }).catch(() => {});
      await navigator.clipboard?.writeText(text);
      return toast('Invitación copiada');
    }
    case 'enable-notif': {
      const r = await Notification.requestPermission();
      toast(r === 'granted' ? 'Avisos activados' : 'Avisos no activados');
      return render();
    }
    case 'export': {
      const blob = new Blob([await store.exportData()], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'despensa-respaldo.json';
      a.click();
      return URL.revokeObjectURL(a.href);
    }
    case 'sign-out': ui.pendingEmail = ''; await store.signOut(); return render();
    case 'change-email': ui.pendingEmail = ''; return render();
    case 'open-base': return openBase();
    case 'close-editor': return editor.close();
    case 'delete-item': {
      const fid = editor.querySelector('form').dataset.id;
      const it = s.items.find((x) => x.id === fid);
      if (!confirm(`¿Eliminar ${it ? it.name : 'este producto'} de la despensa?`)) return;
      editor.close();
      return act(() => store.deleteItem(fid));
    }
    default: return undefined;
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const fd = new FormData(form);
  const s = store.getState();
  switch (form.dataset.form) {
    case 'auth': {
      const email = fd.get('email').trim();
      const password = fd.get('password');
      const mode = e.submitter && e.submitter.value === 'up' ? 'up' : 'in';
      return act(async () => {
        if (mode === 'up') {
          const r = await store.signUp(email, password);
          if (r.needsConfirmation) ui.pendingEmail = email;
        } else {
          await store.signIn(email, password);
        }
        render();
      });
    }
    case 'create':
      return act(async () => {
        await store.createHousehold(fd.get('name').trim(), fd.get('display').trim());
        render();
        if (fd.get('sample') === 'on') openBase();
      });
    case 'join':
      return act(async () => { await store.joinHousehold(fd.get('code'), fd.get('display').trim()); render(); if (!store.getState().household) toast('Solicitud enviada: falta que te aprueben'); });
    case 'rename':
      return act(() => store.renameHousehold(fd.get('name').trim()));
    case 'add-to-list': {
      const name = fd.get('name').trim();
      const existing = s.items.find((x) => x.name.toLowerCase() === name.toLowerCase());
      form.reset();
      if (existing) return act(() => update(existing.id, { manual_list: true }));
      return act(() => store.addItem({ name, section: 'Otros', category: 'Otros', level: 0, min_level: 1, emoji: guessEmoji(name, 'Otros'), manual_list: true }));
    }
    case 'link': {
      const text = String(fd.get('url') || '').trim();
      form.reset();
      if (/https?:\/\//.test(text)) return addFromLink(text);
      return searchStores(text);
    }
    case 'catalog-base': {
      const chosen = new Set(fd.getAll('base'));
      const cat = await loadCatalog();
      const rows = cat.filter((p) => chosen.has(p.slug)).map((p) => {
        const fmt = fd.get('fmt:' + p.slug);
        const v = fmt !== null && fmt !== '' && p.variants ? p.variants[Number(fmt)] : null;
        return v ? itemFromJumbo({ ...v, section: p.section, category: p.category }) : itemFromJumbo(p);
      });
      editor.close();
      if (!rows.length) return undefined;
      return act(async () => {
        await store.addItems(rows);
        toast(`${rows.length} productos agregados`);
        if (activeChains(s).includes('Jumbo')) {
          const refs = new Set(rows.map((r) => r.product_ref));
          const ids = store.getState().items.filter((it) => refs.has(it.product_ref)).map((it) => it.id);
          await refreshJumboPrices(ids);
        }
      });
    }
    case 'store-search': return searchStores(String(fd.get('q') || '').trim());
    case 'mine-base': return act(() => applyMineBase(form));
    case 'receipt':
      editor.close();
      return act(() => applyReceipt(form));
    case 'none':
      return editor.close();
    case 'base': {
      const chosen = new Set(fd.getAll('base'));
      const rows = missingBaseProducts(s.items).filter(([name]) => chosen.has(name))
        .map(([name, section, category]) => ({ name, section, category, level: 3, min_level: 1, emoji: guessEmoji(name, section), manual_list: false }));
      editor.close();
      if (!rows.length) return undefined;
      return act(async () => { await store.addItems(rows); toast(`${rows.length} productos agregados`); });
    }
    case 'item':
      editor.close();
      return act(() => saveItem(form));
    case 'nutri-manual': return act(() => saveNutriManual(form));
    case 'receipt-approve': return act(() => approveReceipt(form));
    case 'receipt-line': return act(() => saveReceiptLine(form));
    case 'voice': return reviewVoice(String(fd.get('spoken') || ''));
    default: return undefined;
  }
});

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-input]');
  if (!el) return;
  if (el.dataset.input === 'base-search') return filterBase();
  if (el.dataset.input === 'search') {
    ui.search = el.value;
    if (ui.search && ui.tab !== 'despensa') { ui.tab = 'despensa'; ui.section = ''; }
    render();
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.name === 'base') {
    const n = editor.querySelectorAll('input[name="base"]:checked').length;
    const b = editor.querySelector('[data-base-count]');
    if (b) b.textContent = 'Agregar ' + n;
    return;
  }
  const el = e.target.closest('[data-input]');
  if (!el) return;
  if (el.dataset.input === 'month') { ui.month = el.value; return render(); }
  if (el.dataset.input === 'cum-n') { ui.cumN = Number(el.value); return render(); }
  if (el.dataset.input === 'min-discount') {
    ui.minDiscount = Number(el.value);
    localStorage.setItem('despensa-min-descuento', String(ui.minDiscount));
    render();
  }
  if (el.dataset.input === 'predict-days') {
    setListRules({ predictDays: Number(el.value) });
    localStorage.setItem(PREDICT_KEY, String(listRules.predictDays));
    render();
  }
  if (el.dataset.input === 'mine-file' && el.files[0]) {
    const file = el.files[0];
    el.value = '';
    return act(() => importMineFile(file));
  }
  if (el.dataset.input === 'photo-search' && el.files[0]) {
    const file = el.files[0];
    el.value = '';
    return photoSearch(file);
  }
  if (el.dataset.input === 'receipt' && el.files[0]) {
    const file = el.files[0];
    el.value = '';
    return readReceipt(file);
  }
  if (el.dataset.input === 'import' && el.files[0]) {
    const text = await el.files[0].text();
    act(async () => { await store.importData(text); toast('Respaldo importado'); });
  }
});

zoomDlg.addEventListener('click', () => zoomDlg.close());
// Filas y tarjetas de producto: también se abren con Enter o espacio.
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role="button"][data-action]')) { e.preventDefault(); e.target.click(); }
});
editor.addEventListener('close', () => { if (scanStop) { scanStop(); scanStop = null; } });

// Para las pruebas automáticas: leer texto de boleta sin pasar por el lector de fotos.
window.__despensa = { importReceiptText, loadCatalog, loadMine, onBarcode, openAddMenu, openDetail, openPhotoResult, searchStores, store: () => store };

start();
