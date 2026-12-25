// Modo compartido: los datos viven en Supabase (plan gratuito) y se sincronizan en vivo
// entre los miembros del hogar. Cada persona entra con su propio correo.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { appendPriceHistory } from './logic.js';

export function createSupabaseStore(url, publishableKey, anonKey = '') {
  const sb = createClient(url, publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const listeners = new Set();
  let user = null;
  let channel = null;
  const data = { household: null, members: [], items: [], stores: [], prices: [], pendingJoin: null };

  const emit = (info) => listeners.forEach((fn) => fn(info));

  const check = ({ data: rows, error }) => {
    if (error) throw new Error(error.message);
    return rows;
  };

  async function loadHousehold() {
    const memberships = check(await sb.from('household_members').select('household_id').eq('user_id', user.id).limit(1));
    if (!memberships.length) {
      data.household = null;
      // ¿Pidió unirse a un hogar y espera respuesta?
      const req = await sb.from('join_requests').select('status, display_name, created_at, households(name)')
        .eq('user_id', user.id).order('created_at', { ascending: false }).limit(1);
      const r = !req.error && req.data && req.data[0];
      data.pendingJoin = r ? { status: r.status, household: (r.households || {}).name || '', at: r.created_at } : null;
      return false;
    }
    data.pendingJoin = null;
    const hid = memberships[0].household_id;
    const [h, members, items, stores, prices] = await Promise.all([
      sb.from('households').select('*').eq('id', hid).single(),
      sb.from('household_members').select('*').eq('household_id', hid),
      sb.from('items').select('*').eq('household_id', hid),
      sb.from('stores').select('*').eq('household_id', hid),
      sb.from('prices').select('*').eq('household_id', hid),
    ]);
    data.household = check(h);
    data.members = check(members);
    data.items = check(items);
    data.stores = check(stores);
    data.prices = check(prices);
    subscribe(hid);
    return true;
  }

  function subscribe(hid) {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('hogar-' + hid);
    for (const table of ['items', 'prices', 'stores', 'household_members']) {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter: 'household_id=eq.' + hid },
        (payload) => applyChange(table, payload),
      );
    }
    channel.subscribe();
  }

  function applyChange(table, payload) {
    const key = table === 'household_members' ? 'members' : table;
    const rowKey = (r) => (table === 'stores' ? r.chain : table === 'household_members' ? r.user_id : r.id);
    const list = data[key];
    if (payload.eventType === 'DELETE') {
      const k = rowKey(payload.old);
      data[key] = list.filter((r) => rowKey(r) !== k);
    } else {
      const row = payload.new;
      const k = rowKey(row);
      const i = list.findIndex((r) => rowKey(r) === k);
      if (i === -1) list.push(row); else list[i] = row;
    }
    const by = payload.new && payload.new.updated_by;
    const fromOther = Boolean(by && user && by !== user.id);
    emit({ fromOther, table, row: payload.new || payload.old, eventType: payload.eventType });
  }

  const hid = () => data.household.id;

  return {
    mode: 'supabase',
    async init() {
      const { data: s } = await sb.auth.getSession();
      user = s.session ? s.session.user : null;
      sb.auth.onAuthStateChange((_event, session) => {
        const was = user && user.id;
        user = session ? session.user : null;
        if ((user && user.id) !== was) emit({ authChanged: true });
      });
      if (!user) return { signedIn: false, hasHousehold: false };
      return { signedIn: true, hasHousehold: await loadHousehold() };
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getState() {
      return {
        me: user ? { id: user.id, name: user.email } : null,
        household: data.household,
        members: data.members,
        items: data.items,
        stores: data.stores,
        prices: data.prices,
        pendingJoin: data.pendingJoin,
      };
    },
    // Entrada con correo y contraseña. Cada persona crea su propia cuenta desde la app.
    // (Se usa contraseña porque en iPhone la app instalada no comparte sesión con Safari,
    // así que un enlace de correo no la deja con la sesión abierta.)
    async signIn(email, password) {
      check(await sb.auth.signInWithPassword({ email, password }));
      const { data: s } = await sb.auth.getSession();
      user = s.session ? s.session.user : null;
      return loadHousehold();
    },
    async signUp(email, password) {
      const redirect = location.origin + location.pathname;
      const res = check(await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirect } }));
      user = res && res.session ? res.session.user : null;
      if (user) await loadHousehold();
      return { needsConfirmation: !user };
    },
    async signOut() {
      if (channel) sb.removeChannel(channel);
      await sb.auth.signOut();
      user = null;
      data.household = null;
    },
    async reload() { return user ? loadHousehold() : false; },
    async createHousehold(name, displayName) {
      check(await sb.rpc('create_household', { p_name: name, p_display_name: displayName }));
      await loadHousehold();
      emit({});
    },
    async joinHousehold(code, displayName) {
      check(await sb.rpc('join_household', { p_code: code.trim().toUpperCase(), p_display_name: displayName }));
      await loadHousehold();
      emit({});
    },
    // Solicitudes para unirse a este hogar que esperan respuesta.
    async joinRequests() {
      if (!data.household) return [];
      const r = await sb.from('join_requests').select('*').eq('household_id', hid()).eq('status', 'pendiente');
      return r.error ? [] : r.data;
    },
    async answerJoin(userId, approve) {
      check(await sb.rpc('answer_join', { p_household: hid(), p_user: userId, p_approve: Boolean(approve) }));
      await loadHousehold();
      emit({});
    },
    // Lee la página de un producto de otra tienda con la función "tienda" del proyecto.
    async storePage(pageUrl, mode = 'product') {
      const { data: s } = await sb.auth.getSession();
      const token = s && s.session && s.session.access_token;
      if (!token || !anonKey) throw new Error('Inicia sesión para leer otras tiendas');
      const r = await fetch(url + '/functions/v1/tienda', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + anonKey, apikey: anonKey, 'x-user-token': token },
        body: JSON.stringify({ url: pageUrl, mode }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('La tienda no respondió (' + r.status + ')'));
      return j;
    },
    // Archivos privados del hogar (gastos, boletas pendientes): depósito listas/<hogar>/<nombre>.
    async privateJson(name) {
      if (!data.household) return null;
      const { data: blob, error } = await sb.storage.from('listas').download(hid() + '/' + name);
      if (error || !blob) return null;
      try { return JSON.parse(await blob.text()); } catch { return null; }
    },
    async savePrivateJson(name, obj) {
      const body = new Blob([JSON.stringify(obj)], { type: 'application/json' });
      check(await sb.storage.from('listas').upload(hid() + '/' + name, body, { upsert: true, contentType: 'application/json' }));
    },
    async renameHousehold(name) {
      check(await sb.from('households').update({ name }).eq('id', hid()));
      data.household.name = name;
      emit({});
    },
    async addItem(item) {
      const rows = check(await sb.from('items').insert({ ...item, household_id: hid() }).select());
      if (rows && rows[0] && !data.items.some((r) => r.id === rows[0].id)) data.items.push(rows[0]);
      emit({});
    },
    async addItems(list) {
      const rows = check(await sb.from('items').insert(list.map((item) => ({ ...item, household_id: hid() }))).select());
      for (const r of rows || []) if (!data.items.some((x) => x.id === r.id)) data.items.push(r);
      emit({});
    },
    async updateItem(id, patch) {
      const rows = check(await sb.from('items').update(patch).eq('id', id).select());
      if (rows && rows[0]) data.items = data.items.map((r) => (r.id === id ? rows[0] : r));
      emit({});
    },
    async deleteItem(id) {
      check(await sb.from('items').delete().eq('id', id));
      data.items = data.items.filter((r) => r.id !== id);
      data.prices = data.prices.filter((p) => p.item_id !== id);
      emit({});
    },
    async setStores(chains) {
      check(await sb.from('stores').delete().eq('household_id', hid()));
      if (chains.length) check(await sb.from('stores').insert(chains.map((chain) => ({ household_id: hid(), chain }))));
      data.stores = chains.map((chain) => ({ household_id: hid(), chain }));
      emit({});
    },
    async setPrice(itemId, chain, price, regularPrice) {
      if (price === null || price === '' || price === undefined) {
        check(await sb.from('prices').delete().eq('item_id', itemId).eq('chain', chain));
        data.prices = data.prices.filter((p) => !(p.item_id === itemId && p.chain === chain));
      } else {
        const prev = data.prices.find((p) => p.item_id === itemId && p.chain === chain);
        const reg = regularPrice === '' || regularPrice == null ? null : Math.round(Number(regularPrice));
        const row = {
          household_id: hid(), item_id: itemId, chain, price: Math.round(Number(price)),
          regular_price: reg,
          source: 'manual',
          history: appendPriceHistory(prev && prev.history, price, reg),
        };
        const rows = check(await sb.from('prices').upsert(row, { onConflict: 'item_id,chain' }).select());
        data.prices = data.prices.filter((p) => !(p.item_id === itemId && p.chain === chain)).concat(rows || []);
      }
      emit({});
    },
    async setPrices(rows) {
      const list = rows.map((r) => {
        const prev = data.prices.find((p) => p.item_id === r.item_id && p.chain === r.chain);
        const reg = r.regular_price == null ? null : Math.round(r.regular_price);
        return { household_id: hid(), item_id: r.item_id, chain: r.chain, price: Math.round(r.price), regular_price: reg, source: r.source || 'jumbo', history: appendPriceHistory(prev && prev.history, r.price, reg), updated_at: new Date().toISOString() };
      });
      const saved = check(await sb.from('prices').upsert(list, { onConflict: 'item_id,chain' }).select()) || [];
      const keys = new Set(saved.map((p) => p.item_id + '|' + p.chain));
      data.prices = data.prices.filter((p) => !keys.has(p.item_id + '|' + p.chain)).concat(saved);
      emit({});
    },
    // Lista privada "Lo que compras" del hogar (depósito listas/<hogar>/mine.json).
    async privateList() {
      if (!data.household) return null;
      const { data: blob, error } = await sb.storage.from('listas').download(hid() + '/mine.json');
      if (error || !blob) return null;
      try { return JSON.parse(await blob.text()); } catch { return null; }
    },
    async savePrivateList(list) {
      const body = new Blob([JSON.stringify(list)], { type: 'application/json' });
      check(await sb.storage.from('listas').upload(hid() + '/mine.json', body, { upsert: true, contentType: 'application/json' }));
    },
    async exportData() {
      const { household, items, stores, prices } = data;
      return JSON.stringify({ household, items, stores, prices }, null, 2);
    },
    // Importa productos y precios de un respaldo (por ejemplo, del modo local) a este hogar.
    async importData(json) {
      const src = JSON.parse(json);
      if (!Array.isArray(src.items)) throw new Error('El archivo no es un respaldo de la despensa.');
      const fields = ['name', 'section', 'category', 'emoji', 'level', 'min_level', 'quantity', 'min_quantity', 'unit', 'manual_list', 'note', 'meta', 'barcode', 'expires_on', 'image_url', 'product_ref'];
      for (const it of src.items) {
        const row = { household_id: hid() };
        for (const f of fields) if (it[f] !== undefined) row[f] = it[f];
        const inserted = check(await sb.from('items').insert(row).select());
        const newId = inserted[0].id;
        for (const p of (src.prices || []).filter((x) => x.item_id === it.id)) {
          check(await sb.from('prices').upsert({
            household_id: hid(), item_id: newId, chain: p.chain, price: p.price,
            regular_price: p.regular_price, source: p.source || 'manual',
          }, { onConflict: 'item_id,chain' }));
        }
      }
      await loadHousehold();
      emit({});
    },
  };
}
