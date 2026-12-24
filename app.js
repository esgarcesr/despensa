import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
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
} from './logic.js';

const ZXING = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.23.0/umd/index.min.js';
const AUTO_KEY = 'despensa-auto-jumbo';
const PREDICT_KEY = 'despensa-prediccion-dias';
setListRules({ predictDays: Number(localStorage.getItem(PREDICT_KEY) ?? 3) });
// Tiendas cuyo precio la app puede leer sola. Las demás se buscan en su página y el precio se anota a mano o sale de la boleta.
const AUTO_CHAINS = ['Jumbo', 'Tottus'];

// Todo cambio de un producto pasa por aquí para registrar compras y agotados (predicción y resumen semanal).
async function update(id, patch, boughtQty) {
  const item = store.getState().items.find((x) => x.id === id);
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
};

let store;

// ---------- Arranque ----------

async function start() {
  if (SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY) {
    const { createSupabaseStore } = await import('./store-supabase.js');
    store = createSupabaseStore(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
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
  openEditor(null, { name: p.name, section: guessSection(p.name), note: p.url, barcode: p.gtin || '', meta: { links: link } });
  if (p.chain) toast(`Producto de ${p.chain}: revisa el nombre y anota el precio. Foto y precio solos llegan desde Jumbo y Tottus.`);
}

async function searchStores(words) {
  $('#sync').textContent = 'Buscando en Jumbo y Tottus…';
  const [j, t] = await Promise.allSettled([jumboSearch(words, 16), tottusSearch(words, 16)]);
  $('#sync').textContent = '';
  const res = j.status === 'fulfilled' ? j.value : [];
  const tot = t.status === 'fulfilled' ? t.value : [];
  ui.searchResults = res;
  ui.tottusResults = tot;
  const row = (p, i, storeName) => `<div class="result-row">
      ${p.img ? `<button type="button" class="thumb" data-action="zoom" data-src="${esc(storeName === 'jumbo' ? imageAt(p.img, 750) : p.img)}"><img src="${esc(storeName === 'jumbo' ? imageAt(p.img, 250) : p.img)}" alt="" loading="lazy"></button>` : ''}
      <div class="info"><div class="name wrap">${esc(p.name)}</div><div class="meta">${formatCLP(p.price)}${p.list > p.price ? ` <s>${formatCLP(p.list)}</s>` : ''}</div></div>
      <button type="button" class="primary" data-action="pick-result" data-store="${storeName}" data-index="${i}">Agregar</button>
    </div>`;
  const others = ['Santa Isabel', 'Lider', 'Mercado Libre', 'PedidosYa Market'];
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>“${esc(words)}”</h2>
    <h3>Jumbo</h3>
    ${j.status === 'rejected' ? '<p class="hint">Jumbo no respondió ahora.</p>' : res.length ? res.map((p, i) => row(p, i, 'jumbo')).join('') : '<p class="empty">Jumbo no encontró productos con esas palabras.</p>'}
    <h3>Tottus</h3>
    ${t.status === 'rejected' ? '<p class="hint">Tottus no respondió ahora.</p>' : tot.length ? tot.map((p, i) => row(p, i, 'tottus')).join('') : '<p class="empty">Tottus no encontró productos con esas palabras.</p>'}
    <h3>Otras tiendas</h3>
    <p class="hint">Estas tiendas no dejan que la app lea sus productos. Ábrelas, copia el enlace del producto y pégalo en la app.</p>
    <div class="chips">${others.map((c) => `<a class="chip" href="${esc(storeSearchUrl(c, words))}" target="_blank" rel="noopener">${esc(c)}</a>`).join('')}</div>
    <p class="hint">Datos e imágenes: Jumbo.cl y Tottus.cl</p>
    <div class="row actions"><button type="button" data-action="close-editor">Cerrar</button></div>
  </form>`;
  editor.showModal();
}

async function onStoreChange(info = {}) {
  if (info.authChanged) {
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
  toast('Error: ' + (e && e.message ? e.message : e));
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
  fab.hidden = !(ui.tab === 'despensa' || ui.tab === 'inicio');
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
  const renderers = { inicio: renderHome, despensa: renderPantry, lista: renderList, ofertas: renderOffers, ajustes: renderSettings };
  view.innerHTML = renderers[ui.tab](s);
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
  const shared = store.mode === 'supabase';
  view.innerHTML = `
    <section class="card setup">
      <h2>Crear un hogar</h2>
      <p>${shared ? 'Después podrás invitar a la otra persona con un código.' : 'Modo local: los datos quedan solo en este navegador. Para compartir, hay que configurar Supabase (ver LEEME.md).'}</p>
      <form data-form="create">
        <input name="name" placeholder="Nombre del hogar (ej. Casa)" required>
        <input name="display" placeholder="Tu nombre" required>
        <label class="check"><input type="checkbox" name="sample" checked> Partir con productos de ejemplo</label>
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

const SAMPLE = [
  ['Leche', 'Refrigerador', 2], ['Huevos', 'Refrigerador', 1], ['Pan', 'Despensa', 0],
  ['Arroz', 'Despensa', 3], ['Fideos', 'Despensa', 2], ['Aceite', 'Despensa', 1],
  ['Café', 'Despensa', 3], ['Papel higiénico', 'Baño', 1], ['Detergente', 'Aseo', 2],
  ['Lavaloza', 'Aseo', 0], ['Plátanos', 'Frutas y verduras', 2],
];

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

// ---------- Inicio ----------

function renderHome(s) {
  const g = groupByPriority(s.items);
  const offers = offersForList(s.items, s.prices, activeChains(s), ui.minDiscount).slice(0, 3);
  const block = (title, list, cls) => `<section class="block ${cls}">
      <h2>${title} <span class="count">${list.length}</span></h2>
      ${list.length ? list.map((it) => itemRow(it, s, { showSection: true })).join('') : '<p class="empty">Nada aquí.</p>'}
    </section>`;
  const sum = weeklySummary(s.items, s.prices, activeChains(s));
  const recipes = matchRecipes(s.items);
  const ready = recipes.filter((r) => r.ready).length;
  return `
    <section class="card week">
      <h2>Esta semana</h2>
      <p class="meta">${sum.bought.length} compras · ${sum.ranOut.length} agotados${sum.priced ? ` · gasto estimado ${formatCLP(sum.spend)}` : ''}</p>
      <div class="row">
        <button data-action="open-summary">Ver resumen semanal</button>
        <button data-action="open-recipes">🍳 Recetas${ready ? ` (${ready} listas)` : ''}</button>
      </div>
    </section>
    ${sum.expiring.length ? `<section class="block ya"><h2>Vence pronto <span class="count">${sum.expiring.length}</span></h2>${sum.expiring.map((x) => itemRow(x.item, s, { showSection: true })).join('')}</section>` : ''}
    ${sum.soon.length ? `<section class="block pronto"><h2>Se acabaría esta semana <span class="count">${sum.soon.length}</span></h2>${sum.soon.map((x) => itemRow(x.item, s, { showSection: true })).join('')}</section>` : ''}
    ${offers.length ? `<section class="card offers-strip">
      <h2>🏷️ Ofertas de lo que te falta</h2>
      ${offers.map((o) => `<div class="offer-line"><span>${esc(o.item.emoji || guessEmoji(o.item.name, o.item.section))} ${esc(o.item.name)}</span><span>${formatCLP(o.price.price)} en ${esc(o.price.chain)} <span class="badge offer">-${o.pct}%</span></span></div>`).join('')}
    </section>` : ''}
    ${!s.items.length ? '<p class="empty big">Aún no hay productos. Toca ＋ para agregar el primero.</p>' : ''}
    ${block('Comprar ya', g.ya, 'ya')}
    ${block('Pronto', g.pronto, 'pronto')}
    <section class="block ok">
      <h2><button class="link" data-action="toggle-ok">Suficiente <span class="count">${g.ok.length}</span> ${ui.showOk ? '▲' : '▼'}</button></h2>
      ${ui.showOk ? g.ok.map((it) => itemRow(it, s, { showSection: true })).join('') : ''}
    </section>`;
}

// ---------- Despensa ----------

function renderPantry(s) {
  const q = ui.search.trim().toLowerCase();
  const items = s.items.filter((it) => (!q || it.name.toLowerCase().includes(q)) && (!ui.section || it.section === ui.section));
  const used = SECTIONS.filter((sec) => s.items.some((it) => it.section === sec.name)).concat(
    [...new Set(s.items.map((it) => it.section))].filter((n) => !SECTIONS.some((x) => x.name === n)).map((name) => ({ name, emoji: '📦' })),
  );
  const groups = used
    .map((sec) => ({ sec, list: items.filter((it) => it.section === sec.name).sort(byName) }))
    .filter((g) => g.list.length);
  return `
    <form class="addbar" data-form="link">
      <input name="url" autocomplete="off" placeholder="Buscar en Jumbo o pegar un enlace" required>
      <button>Buscar</button>
    </form>
    <div class="row two">
      <button data-action="scan">📷 Escanear código</button>
      <label class="button receipt-btn">📄 Subir boleta<input type="file" accept="image/*,application/pdf" data-input="receipt" hidden></label>
    </div>
    <div class="searchbar"><input type="search" data-input="search" placeholder="Buscar producto" value="${esc(ui.search)}"></div>
    <div class="chips">
      <button class="chip${ui.section === '' ? ' on' : ''}" data-action="section" data-section="">Todo</button>
      ${used.map((sec) => `<button class="chip${ui.section === sec.name ? ' on' : ''}" data-action="section" data-section="${esc(sec.name)}">${sec.emoji} ${esc(sec.name)}</button>`).join('')}
    </div>
    ${groups.map((g) => `<section class="block"><h2>${g.sec.emoji} ${esc(g.sec.name)} <span class="count">${g.list.length}</span></h2>${g.list.map((it) => itemRow(it, s)).join('')}</section>`).join('')
      || '<p class="empty big">No hay productos que coincidan.</p>'}`;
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
    </section>
    <section class="card">
      <h2>Lista base</h2>
      <p class="hint">300 productos de Jumbo con foto, descripción y tabla nutricional. Eliges cuáles agregar.</p>
      <button data-action="open-base">Elegir productos de la lista base</button>
      <p class="hint">Datos e imágenes de productos: Jumbo.cl y Tottus.cl.</p>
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
    <p class="hint center">Despensa v6</p>`;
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
    <label>Pasillo <select name="category">${CATEGORIES.map((c) => `<option${c === (it ? it.category || guessCategory(it.section) : guessCategory(sec)) ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <div class="row">
      <label>Nivel <select name="level">${LEVELS.map((l) => `<option value="${l.value}"${Number(it ? it.level : 3) === l.value ? ' selected' : ''}>${l.label}</option>`).join('')}</select></label>
      <label>Avisar desde <select name="min_level">${LEVELS.slice(0, 3).map((l) => `<option value="${l.value}"${Number(it ? it.min_level ?? 1 : 1) === l.value ? ' selected' : ''}>${l.label}</option>`).join('')}</select></label>
    </div>
    <details${it && it.quantity !== null && it.quantity !== undefined ? ' open' : ''}>
      <summary>Llevar cantidad exacta (opcional)</summary>
      <div class="row">
        <label>Cantidad <input name="quantity" type="number" step="any" min="0" value="${esc(it ? it.quantity ?? '' : '')}" class="short"></label>
        <label>Mínimo <input name="min_quantity" type="number" step="any" min="0" value="${esc(it ? it.min_quantity ?? '' : '')}" class="short"></label>
        <label>Unidad <input name="unit" value="${esc(it ? it.unit || '' : '')}" placeholder="un, kg, L" class="short"></label>
      </div>
    </details>
    <div class="row">
      <label>Vence el <input name="expires_on" type="date" value="${esc(it ? it.expires_on || '' : prefill.expires_on || '')}"></label>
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
  editor.innerHTML = `<form method="dialog" data-form="none" class="detail">
    ${it.image_url ? `<button type="button" class="detail-img" data-action="zoom" data-src="${esc(imageAt(it.image_url, 750))}"><img src="${esc(imageAt(it.image_url, 500))}" alt="Foto de ${esc(it.name)}"></button>` : `<div class="detail-emoji">${esc(it.emoji || guessEmoji(it.name, it.section))}</div>`}
    <h2>${esc(it.name)}</h2>
    <p class="meta">${esc(it.section)} · ${esc(it.category || guessCategory(it.section))}${c && c.brand ? ' · ' + esc(c.brand) : ''}</p>
    ${levelButtons(it)}
    ${c && c.desc ? `<h3>Descripción</h3><p>${esc(c.desc)}</p>` : ''}
    ${nutri ? `<h3>Información nutricional</h3>
      <table class="nutri"><thead><tr>${nutri.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${nutri.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : ''}
    ${!c && it.product_ref ? '<p class="hint">La descripción y la tabla nutricional están disponibles para los 300 productos de la lista base.</p>' : ''}
    ${!it.product_ref ? '<p class="hint">Este producto no está vinculado a Jumbo, así que no tiene foto ni ficha. Puedes buscarlo en Jumbo desde la pestaña Despensa.</p>' : ''}
    ${detailStatus(it)}
    ${ps.length ? `<h3>Precios</h3>${ps.map((p) => {
      const st = priceStats(p.history);
      return `<div class="total-line"><span>${esc(p.chain)}</span><span>${formatCLP(p.price)}${p.regular_price > p.price ? ` <s>${formatCLP(p.regular_price)}</s>` : ''}${isLowestSeen(p) ? ' <span class="badge offer">más bajo</span>' : ''}</span></div>
        ${st && st.count > 1 ? `<div class="price-hist">${(p.history || []).slice(-8).map((h) => `<span title="${esc(String(h.at).slice(0, 10))}">${esc(String(h.at).slice(5, 10).split('-').reverse().join('/'))} ${formatCLP(h.price)}</span>`).join('')}</div>
        <p class="hint">Desde ${esc(st.since.split('-').reverse().join('/'))}: mínimo ${formatCLP(st.min)}, promedio ${formatCLP(st.avg)}, máximo ${formatCLP(st.max)}.</p>` : ''}`;
    }).join('')}` : ''}
    ${storesBlock(it, s)}
    <div data-variants></div>
    ${it.note ? `<p class="meta">${/^https?:\/\//.test(it.note) ? `<a href="${esc(it.note)}" target="_blank" rel="noopener">Ver en el supermercado</a>` : esc(it.note)}</p>` : ''}
    ${c ? '<p class="hint">Datos e imágenes: Jumbo.cl</p>' : ''}
    <div class="row actions">
      <button type="button" data-action="close-editor">Cerrar</button>
      <button type="button" class="primary" data-action="edit-from-detail" data-id="${esc(it.id)}">Editar</button>
    </div>
  </form>`;
  ui.detailId = id;
  if (!editor.open) editor.showModal();
  loadVariants(it, c);
}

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

async function openBase() {
  const s = store.getState();
  const cat = await loadCatalog();
  if (cat.length) return openCatalogBase(s, cat);
  const missing = missingBaseProducts(s.items);
  if (!missing.length) return toast('Ya tienes todos los productos de la lista base.');
  const sections = [...new Set(missing.map(([, sec]) => sec))];
  editor.innerHTML = `<form method="dialog" data-form="base">
    <h2>Lista base</h2>
    <p class="hint">Desmarca lo que no usas. Quedan como "Lleno"; después baja el nivel de lo que tengas poco.</p>
    ${sections.map((sec) => `<fieldset><legend>${esc(sec)}</legend><div class="base-grid">
      ${missing.filter(([, x]) => x === sec).map(([name]) => `<label class="check"><input type="checkbox" name="base" value="${esc(name)}" checked> ${esc(guessEmoji(name, sec))} ${esc(name)}</label>`).join('')}
    </div></fieldset>`).join('')}
    <div class="row actions">
      <button type="button" data-action="close-editor">Cancelar</button>
      <button class="primary">Agregar seleccionados</button>
    </div>
  </form>`;
  editor.showModal();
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

// Compara cada línea con la despensa y con la lista base, y muestra la revisión antes de agregar.
async function importReceiptText(text) {
  const s = store.getState();
  const cat = await loadCatalog();
  const lines = parseReceiptText(text);
  ui.receiptChain = detectReceiptChain(text);
  ui.receipt = lines.map((l) => {
    const inPantry = bestMatch(l.name, s.items);
    const inCatalog = inPantry ? null : bestMatch(l.name, cat);
    return { ...l, pantryId: inPantry ? inPantry.item.id : null, catalogSlug: inCatalog ? inCatalog.item.slug : null };
  });
  editor.innerHTML = `<form method="dialog" data-form="receipt">
    <h2>Productos de la boleta</h2>
    ${lines.length ? `<p class="hint">Revisa nombres y cantidades. Lo comprado se suma a la despensa como "Lleno".</p>
    <label class="inline">Tienda <select name="chain"><option value="">No guardar precios</option>${CHAINS.map((c) => `<option${c === ui.receiptChain ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <p class="hint">Con la tienda elegida, el precio de cada producto queda guardado para comparar.</p>
    ${ui.receipt.map((r, i) => {
      const pantry = r.pantryId ? s.items.find((x) => x.id === r.pantryId) : null;
      const cp = r.catalogSlug ? catalogBySlug(cat, r.catalogSlug) : null;
      const img = pantry ? pantry.image_url : cp ? imageAt(cp.img, 250) : null;
      const label = pantry ? `Ya en tu despensa: ${pantry.name}` : cp ? `Lista base: ${cp.name}` : 'Producto nuevo';
      return `<div class="receipt-row">
        <input type="checkbox" name="use:${i}" checked aria-label="Agregar">
        ${img ? `<img src="${esc(img)}" alt="">` : '<span class="emoji small">🧾</span>'}
        <div class="info">
          <input name="name:${i}" value="${esc(r.name)}" aria-label="Nombre">
          <div class="meta">${esc(label)}</div>
        </div>
        <input name="qty:${i}" type="number" min="1" step="1" value="${esc(r.qty)}" class="qty-in" aria-label="Cantidad">
        <input name="price:${i}" type="number" min="0" step="1" value="${esc(r.price || '')}" class="qty-in" placeholder="$" aria-label="Precio unitario">
      </div>`;
    }).join('')}` : '<p class="empty">No encontré productos en el archivo. Prueba con una foto más nítida y derecha, o con el PDF de la compra.</p>'}
    <details><summary>Ver el texto leído</summary><pre class="raw">${esc(text)}</pre></details>
    <div class="row actions">
      <button type="button" data-action="close-editor">Cancelar</button>
      ${lines.length ? '<button class="primary">Agregar a la despensa</button>' : ''}
    </div>
  </form>`;
  editor.showModal();
}

async function applyReceipt(form) {
  const s = store.getState();
  const cat = await loadCatalog();
  const fd = new FormData(form);
  const news = [];
  const chain = String(fd.get('chain') || '');
  const priced = [];
  let updated = 0;
  for (let i = 0; i < ui.receipt.length; i++) {
    if (fd.get('use:' + i) !== 'on') continue;
    const r = ui.receipt[i];
    const name = String(fd.get('name:' + i) || '').trim();
    const qty = Math.max(1, Number(fd.get('qty:' + i)) || 1);
    const unit = Math.round(Number(fd.get('price:' + i)) || 0);
    if (!name) continue;
    let pantry = r.pantryId && name === r.name ? s.items.find((x) => x.id === r.pantryId) : null;
    let cp = r.catalogSlug && name === r.name ? catalogBySlug(cat, r.catalogSlug) : null;
    if (name !== r.name) {
      const m = bestMatch(name, s.items);
      pantry = m ? m.item : null;
      if (!pantry) { const mc = bestMatch(name, cat); cp = mc ? mc.item : null; }
    }
    if (pantry) {
      await update(pantry.id, boughtPatch(pantry, qty), qty);
      if (chain && unit) priced.push({ id: pantry.id, price: unit });
      updated++;
    } else if (cp) {
      news.push({ item: itemFromJumbo(cp), price: unit });
    } else {
      const section = guessSection(name);
      news.push({ item: { name, section, category: guessCategory(section), emoji: guessEmoji(name, section), level: 3, min_level: 1, manual_list: false }, price: unit });
    }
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
  toast(`Boleta: ${updated} actualizados y ${news.length} nuevos${priced.length ? `, ${priced.length} precios de ${chain} guardados` : ''}.`);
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
async function openScanner() {
  editor.innerHTML = `<form method="dialog" data-form="none" class="scanner">
    <h2>Escanear código de barras</h2>
    <video playsinline muted></video>
    <p class="hint" data-scan-msg>Apunta la cámara al código del envase.</p>
    <form-row class="row"><input name="manual-code" inputmode="numeric" placeholder="o escribe el número"><button type="button" data-action="scan-manual">Buscar</button></form-row>
    <div class="row actions"><button type="button" data-action="close-editor">Cerrar</button></div>
  </form>`;
  editor.showModal();
  const video = editor.querySelector('video');
  const msg = editor.querySelector('[data-scan-msg]');
  try {
    if ('BarcodeDetector' in window) {
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      await video.play();
      let alive = true;
      scanStop = () => { alive = false; stream.getTracks().forEach((t) => t.stop()); };
      const loop = async () => {
        if (!alive || !editor.open) return scanStop && scanStop();
        try {
          const codes = await det.detect(video);
          if (codes.length) { scanStop(); return onBarcode(codes[0].rawValue); }
        } catch { /* cuadro sin código */ }
        setTimeout(loop, 250);
      };
      loop();
    } else {
      if (!window.ZXing) await loadScript(ZXING);
      const reader = new window.ZXing.BrowserMultiFormatReader();
      scanStop = () => reader.reset();
      reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, video, (result) => {
        if (result) { scanStop(); onBarcode(result.getText()); }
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
  const c = catalogByBarcode(cat, code);
  if (c) return openEditor(null, { ...itemFromJumbo(c), barcode: code, price: c.price, list: c.list });
  // Open Food Facts: base de datos abierta de productos por código de barras.
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands,image_front_small_url,categories`);
    const j = await r.json();
    if (j && j.product && j.product.product_name) {
      const name = [j.product.product_name, (j.product.brands || '').split(',')[0]].filter(Boolean).join(' ').trim();
      const section = guessSection(name + ' ' + (j.product.categories || ''));
      return openEditor(null, { name, section, barcode: code, image_url: j.product.image_front_small_url || null, note: 'Datos: Open Food Facts' });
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
  if (e.target.closest('#fab')) return openEditor(null);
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
    case 'pick-result': {
      if (el.dataset.store === 'tottus') {
        const t = ui.tottusResults && ui.tottusResults[Number(el.dataset.index)];
        if (t) openEditor(null, { ...itemFromTottus(t), prices: { Tottus: { price: t.price, list: t.list } } });
        return undefined;
      }
      const p = ui.searchResults && ui.searchResults[Number(el.dataset.index)];
      if (p) openEditor(null, { ...itemFromJumbo(p), price: p.price, list: p.list });
      return undefined;
    }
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
    case 'scan': return openScanner();
    case 'scan-manual': return onBarcode(editor.querySelector('[name="manual-code"]').value);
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
    case 'suggest-add': return act(() => update(id, { manual_list: true }));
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
      return act(() => update(id, patch));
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
        if (fd.get('sample') === 'on') {
          for (const [name, section, level] of SAMPLE) {
            await store.addItem({ name, section, level, min_level: 1, category: guessCategory(section), emoji: guessEmoji(name, section), manual_list: false });
          }
        }
        render();
      });
    case 'join':
      return act(async () => { await store.joinHousehold(fd.get('code'), fd.get('display').trim()); render(); });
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
    default: return undefined;
  }
});

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-input]');
  if (!el) return;
  if (el.dataset.input === 'base-search') return filterBase();
  if (el.dataset.input === 'search') {
    ui.search = el.value;
    const pos = el.selectionStart;
    render();
    const again = view.querySelector('[data-input="search"]');
    again.focus();
    again.setSelectionRange(pos, pos);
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
editor.addEventListener('close', () => { if (scanStop) { scanStop(); scanStop = null; } });

// Para las pruebas automáticas: leer texto de boleta sin pasar por el lector de fotos.
window.__despensa = { importReceiptText, loadCatalog, onBarcode };

start();
