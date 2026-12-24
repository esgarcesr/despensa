import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { createLocalStore } from './store-local.js';
import {
  LEVELS, SECTIONS, CHAINS, CATEGORIES, guessEmoji, guessCategory, priority, isOnList,
  groupByPriority, shoppingList, boughtPatch, offersForList, totalsByChain, cheapestChain,
  bestPrice, pricesFor, isOffer, discountPct, formatCLP, byName,
  missingBaseProducts, guessSection, parseProductLink, BASE_PRODUCTS,
  imageAt, refOf, catalogByRef, catalogBySlug, jumboSlug, bestMatch, parseReceiptText, itemFromJumbo, tokens,
} from './logic.js';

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
  openEditor(null, { name: p.name, section: guessSection(p.name), note: p.url });
  if (p.chain) toast(`Producto de ${p.chain}: revisa el nombre y guarda. La foto solo se trae desde Jumbo.`);
}

async function searchJumbo(words) {
  $('#sync').textContent = 'Buscando en Jumbo…';
  let res = [];
  try {
    res = await jumboSearch(words, 20);
  } catch (e) {
    $('#sync').textContent = '';
    return showError(e);
  }
  $('#sync').textContent = '';
  ui.searchResults = res;
  editor.innerHTML = `<form method="dialog" data-form="none">
    <h2>Jumbo: “${esc(words)}”</h2>
    ${res.length ? res.map((p, i) => `<div class="result-row">
      <button type="button" class="thumb" data-action="zoom" data-src="${esc(imageAt(p.img, 750))}"><img src="${esc(imageAt(p.img, 250))}" alt="" loading="lazy"></button>
      <div class="info"><div class="name wrap">${esc(p.name)}</div><div class="meta">${formatCLP(p.price)}${p.list > p.price ? ` <s>${formatCLP(p.list)}</s>` : ''}</div></div>
      <button type="button" class="primary" data-action="pick-result" data-index="${i}">Agregar</button>
    </div>`).join('') : '<p class="empty">Jumbo no encontró productos con esas palabras.</p>'}
    <p class="hint">Datos e imágenes: Jumbo.cl</p>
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
      <div class="meta">${esc(opts.showSection ? it.section : (it.category || guessCategory(it.section)))}${best ? ` · ${formatCLP(best.price)} en ${esc(best.chain)}` : ''}${offer ? ` <span class="badge offer">-${discountPct(best)}%</span>` : ''}</div>
    </div>
    ${tracksQty ? qtyControls(it) : levelButtons(it)}
  </div>`;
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
  return `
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
    <label class="button receipt-btn">📄 Subir boleta, factura u orden<input type="file" accept="image/*,application/pdf" data-input="receipt" hidden></label>
    <div class="searchbar"><input type="search" data-input="search" placeholder="Buscar producto" value="${esc(ui.search)}"></div>
    <div class="chips">
      <button class="chip${ui.section === '' ? ' on' : ''}" data-action="section" data-section="">Todo</button>
      ${used.map((sec) => `<button class="chip${ui.section === sec.name ? ' on' : ''}" data-action="section" data-section="${esc(sec.name)}">${sec.emoji} ${esc(sec.name)}</button>`).join('')}
    </div>
    ${groups.map((g) => `<section class="block"><h2>${g.sec.emoji} ${esc(g.sec.name)} <span class="count">${g.list.length}</span></h2>${g.list.map((it) => itemRow(it, s)).join('')}</section>`).join('')
      || '<p class="empty big">No hay productos que coincidan.</p>'}`;
}

// ---------- Lista de compras ----------

function renderList(s) {
  const chains = activeChains(s);
  const groups = shoppingList(s.items);
  const totals = totalsByChain(s.items, s.prices, chains);
  const cheap = cheapestChain(totals);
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
    </section>` : ''}
    ${!chains.length ? '<p class="hint card">Elige tus supermercados en Ajustes para ver totales y ofertas.</p>' : ''}
    ${groups.map((g) => `<section class="block"><h2>${esc(g.category)}</h2>${g.items.map((it) => {
      const best = bestPrice(s.prices, it.id, chains);
      return `<div class="item list-item prio-${priority(it)}">
        <button class="check-btn" data-action="bought" data-id="${esc(it.id)}" aria-label="Marcar ${esc(it.name)} como comprado"></button>
        ${thumb(it, true)}
        <div class="info" data-action="detail" data-id="${esc(it.id)}">
          <div class="name">${esc(it.name)}</div>
          <div class="meta">${priority(it) === 'ya' ? '<span class="badge ya">Comprar ya</span>' : priority(it) === 'pronto' ? '<span class="badge pronto">Pronto</span>' : '<span class="badge">Agregado</span>'}${best ? ` ${formatCLP(best.price)} en ${esc(best.chain)}${isOffer(best) ? ` <span class="badge offer">-${discountPct(best)}%</span>` : ''}` : ''}</div>
        </div>
      </div>`;
    }).join('')}</section>`).join('') || '<p class="empty big">La lista está vacía. Todo tiene stock suficiente.</p>'}`;
}

// ---------- Ofertas ----------

function renderOffers(s) {
  const chains = activeChains(s);
  const offers = offersForList(s.items, s.prices, chains, ui.minDiscount);
  const listed = s.items.filter(isOnList).sort(byName);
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
      <p class="hint">En esta versión los precios se anotan a mano (precio de hoy y precio normal), por ejemplo al revisar el sitio o el folleto. La lectura automática de Jumbo, Lider, Santa Isabel, Unimarc y Tottus queda para la próxima versión.</p>
      ${!chains.length ? '<p class="hint">Primero elige tus supermercados en Ajustes.</p>' : ''}
      ${chains.length ? listed.map((it) => {
        const ps = pricesFor(s.prices, it.id).filter((p) => chains.includes(p.chain));
        return `<div class="price-row" data-action="edit" data-id="${esc(it.id)}">
          <span>${esc(it.emoji || guessEmoji(it.name, it.section))} ${esc(it.name)}</span>
          <span class="meta">${ps.length ? ps.map((p) => `${esc(p.chain)} ${formatCLP(p.price)}`).join(' · ') : 'Sin precios · tocar para anotar'}</span>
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
      ${chains.includes('Jumbo') ? `<h3>Precios de Jumbo</h3>
      <button data-action="jumbo-prices">Actualizar precios de Jumbo</button>
      <p class="hint">Lee el precio de hoy y el normal de los productos que vienen de Jumbo, y marca las ofertas.</p>` : ''}
      <p class="hint">Datos e imágenes de productos: Jumbo.cl.</p>
    </section>
    <section class="card">
      <h2>Mis supermercados</h2>
      <div class="chips">${CHAINS.map((c) => `<button class="chip${chains.includes(c) ? ' on' : ''}" data-action="toggle-chain" data-chain="${esc(c)}">${esc(c)}</button>`).join('')}</div>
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
    <p class="hint center">Despensa v1</p>`;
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
    return '';
  };
  const img = it ? it.image_url : prefill.image_url;
  editor.innerHTML = `<form method="dialog" data-form="item" data-id="${esc(id || '')}">
    <h2>${it ? 'Editar producto' : 'Nuevo producto'}</h2>
    ${img ? `<img class="editor-img" src="${esc(img)}" alt="">` : ''}
    <input type="hidden" name="image_url" value="${esc(img || '')}">
    <input type="hidden" name="product_ref" value="${esc(it ? it.product_ref || '' : prefill.product_ref || '')}">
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
    <label>Nota o enlace <input name="note" value="${esc(it ? it.note || '' : prefill.note || '')}" placeholder="Marca, tamaño o dirección del producto"></label>
    <label class="check"><input type="checkbox" name="manual_list"${it && it.manual_list ? ' checked' : ''}> Dejar en la lista aunque haya stock</label>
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
    ${ps.length ? `<h3>Precios</h3>${ps.map((p) => `<div class="total-line"><span>${esc(p.chain)}</span><span>${formatCLP(p.price)}${p.regular_price > p.price ? ` <s>${formatCLP(p.regular_price)}</s>` : ''}</span></div>`).join('')}` : ''}
    ${it.note ? `<p class="meta">${/^https?:\/\//.test(it.note) ? `<a href="${esc(it.note)}" target="_blank" rel="noopener">Ver en el supermercado</a>` : esc(it.note)}</p>` : ''}
    ${c ? '<p class="hint">Datos e imágenes: Jumbo.cl</p>' : ''}
    <div class="row actions">
      <button type="button" data-action="close-editor">Cerrar</button>
      <button type="button" class="primary" data-action="edit-from-detail" data-id="${esc(it.id)}">Editar</button>
    </div>
  </form>`;
  ui.detailId = id;
  if (!editor.open) editor.showModal();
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
      ${avail.map((p) => `<label class="base-row" data-section="${esc(p.section)}" data-text="${esc(tokens(p.name).join(' '))}">
        <input type="checkbox" name="base" value="${esc(p.slug)}">
        <img src="${esc(imageAt(p.img, 250))}" alt="" loading="lazy">
        <span>${esc(p.name)}</span>
      </label>`).join('')}
    </div>
    <p class="hint">Quedan como "Lleno"; después baja el nivel de lo que tengas poco. Datos e imágenes: Jumbo.cl</p>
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
async function refreshJumboPrices(onlyIds = null) {
  const s = store.getState();
  const linked = s.items.filter((it) => it.product_ref && it.product_ref.startsWith('jumbo:') && (!onlyIds || onlyIds.includes(it.id)));
  if (!linked.length) return toast('No hay productos vinculados a Jumbo.');
  let done = 0;
  let offers = 0;
  const rows = [];
  for (const it of linked) {
    $('#sync').textContent = `Precios Jumbo ${++done}/${linked.length}…`;
    const p = await jumboBySlug(it.product_ref.slice(6)).catch(() => null);
    if (p && p.price) {
      rows.push({ item_id: it.id, chain: 'Jumbo', price: p.price, regular_price: p.list > p.price ? p.list : null });
      if (p.list > p.price) offers++;
    }
  }
  $('#sync').textContent = '';
  if (rows.length) await store.setPrices(rows);
  toast(`Precios de Jumbo actualizados: ${rows.length} de ${linked.length}${offers ? `, ${offers} en oferta` : ''}.`);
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
  ui.receipt = lines.map((l) => {
    const inPantry = bestMatch(l.name, s.items);
    const inCatalog = inPantry ? null : bestMatch(l.name, cat);
    return { ...l, pantryId: inPantry ? inPantry.item.id : null, catalogSlug: inCatalog ? inCatalog.item.slug : null };
  });
  editor.innerHTML = `<form method="dialog" data-form="receipt">
    <h2>Productos de la boleta</h2>
    ${lines.length ? `<p class="hint">Revisa nombres y cantidades. Lo comprado se suma a la despensa como "Lleno".</p>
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
  let updated = 0;
  for (let i = 0; i < ui.receipt.length; i++) {
    if (fd.get('use:' + i) !== 'on') continue;
    const r = ui.receipt[i];
    const name = String(fd.get('name:' + i) || '').trim();
    const qty = Math.max(1, Number(fd.get('qty:' + i)) || 1);
    if (!name) continue;
    let pantry = r.pantryId && name === r.name ? s.items.find((x) => x.id === r.pantryId) : null;
    let cp = r.catalogSlug && name === r.name ? catalogBySlug(cat, r.catalogSlug) : null;
    if (name !== r.name) {
      const m = bestMatch(name, s.items);
      pantry = m ? m.item : null;
      if (!pantry) { const mc = bestMatch(name, cat); cp = mc ? mc.item : null; }
    }
    if (pantry) {
      await store.updateItem(pantry.id, boughtPatch(pantry, qty));
      updated++;
    } else if (cp) {
      news.push(itemFromJumbo(cp));
    } else {
      const section = guessSection(name);
      news.push({ name, section, category: guessCategory(section), emoji: guessEmoji(name, section), level: 3, min_level: 1, manual_list: false });
    }
  }
  if (news.length) await store.addItems(news);
  toast(`Boleta: ${updated} actualizados y ${news.length} nuevos en la despensa.`);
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
  };
  let id = form.dataset.id;
  if (id) {
    await store.updateItem(id, item);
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
    case 'level': return act(async () => {
      await store.updateItem(id, { level: Number(el.dataset.level) });
      if (editor.open && editor.querySelector('.detail')) openDetail(id);
    });
    case 'qty': {
      const q = Math.max(0, Number(item.quantity || 0) + Number(el.dataset.delta));
      const patch = { quantity: q };
      if (q === 0) patch.level = 0;
      else if (Number(item.level) === 0) patch.level = 3;
      return act(() => store.updateItem(id, patch));
    }
    case 'bought': {
      let qty = null;
      if (item.quantity !== null && item.quantity !== undefined) {
        const answer = prompt(`¿Cuántos ${item.unit || ''} de ${item.name} compraste?`, '1');
        if (answer === null) return;
        qty = Number(answer.replace(',', '.')) || 0;
      }
      return act(() => store.updateItem(id, boughtPatch(item, qty)));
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
      if (existing) return act(() => store.updateItem(existing.id, { manual_list: true }));
      return act(() => store.addItem({ name, section: 'Otros', category: 'Otros', level: 0, min_level: 1, emoji: guessEmoji(name, 'Otros'), manual_list: true }));
    }
    case 'link': {
      const text = String(fd.get('url') || '').trim();
      form.reset();
      if (/https?:\/\//.test(text)) return addFromLink(text);
      return searchJumbo(text);
    }
    case 'catalog-base': {
      const chosen = new Set(fd.getAll('base'));
      const cat = await loadCatalog();
      const rows = cat.filter((p) => chosen.has(p.slug)).map((p) => itemFromJumbo(p));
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

// Para las pruebas automáticas: leer texto de boleta sin pasar por el lector de fotos.
window.__despensa = { importReceiptText, loadCatalog };

start();
