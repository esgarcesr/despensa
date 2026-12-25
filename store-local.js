// Modo local: guarda todo en este navegador. Sirve para probar la app sin cuentas.
// No se comparte con nadie; para compartir se usa store-supabase.js.

import { appendPriceHistory } from './logic.js';

const KEY = 'despensa-local-v1';

const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) { /* datos dañados: se parte de cero */ }
  return null;
}

export function createLocalStore() {
  let state = load();
  const listeners = new Set();
  const me = { id: 'local', name: 'Tú' };

  const save = () => {
    localStorage.setItem(KEY, JSON.stringify(state));
    listeners.forEach((fn) => fn({ fromOther: false }));
  };

  const now = () => new Date().toISOString();

  return {
    mode: 'local',
    async init() {
      return { signedIn: true, hasHousehold: Boolean(state) };
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getState() {
      return {
        me,
        household: state ? state.household : null,
        members: state ? [{ user_id: me.id, display_name: state.household.owner_name || me.name }] : [],
        items: state ? state.items : [],
        stores: state ? state.stores : [],
        prices: state ? state.prices : [],
      };
    },
    async createHousehold(name, displayName) {
      state = {
        household: { id: uid(), name, join_code: 'LOCAL', owner_name: displayName },
        items: [],
        stores: [],
        prices: [],
      };
      save();
    },
    async joinHousehold() {
      throw new Error('En modo local no se puede unir a otro hogar. Configura Supabase para compartir.');
    },
    async addItem(item) {
      state.items.push({ ...item, id: uid(), household_id: state.household.id, updated_by: me.id, updated_at: now() });
      save();
    },
    async addItems(list) {
      for (const item of list) state.items.push({ ...item, id: uid(), household_id: state.household.id, updated_by: me.id, updated_at: now() });
      save();
    },
    async updateItem(id, patch) {
      state.items = state.items.map((it) => (it.id === id ? { ...it, ...patch, updated_by: me.id, updated_at: now() } : it));
      save();
    },
    async deleteItem(id) {
      state.items = state.items.filter((it) => it.id !== id);
      state.prices = state.prices.filter((p) => p.item_id !== id);
      save();
    },
    async setStores(chains) {
      state.stores = chains.map((chain) => ({ household_id: state.household.id, chain }));
      save();
    },
    async setPrice(itemId, chain, price, regularPrice) {
      const prev = state.prices.find((p) => p.item_id === itemId && p.chain === chain);
      state.prices = state.prices.filter((p) => !(p.item_id === itemId && p.chain === chain));
      if (price !== null && price !== '' && price !== undefined) {
        const reg = regularPrice === '' || regularPrice == null ? null : Number(regularPrice);
        state.prices.push({
          id: uid(), household_id: state.household.id, item_id: itemId, chain,
          price: Number(price), regular_price: reg,
          source: 'manual', updated_at: now(), history: appendPriceHistory(prev && prev.history, price, reg),
        });
      }
      save();
    },
    async setPrices(rows) {
      for (const r of rows) {
        const prev = state.prices.find((p) => p.item_id === r.item_id && p.chain === r.chain);
        state.prices = state.prices.filter((p) => !(p.item_id === r.item_id && p.chain === r.chain));
        state.prices.push({ id: uid(), household_id: state.household.id, item_id: r.item_id, chain: r.chain, price: Number(r.price), regular_price: r.regular_price == null ? null : Number(r.regular_price), source: r.source || 'jumbo', updated_at: now(), history: appendPriceHistory(prev && prev.history, r.price, r.regular_price) });
      }
      save();
    },
    async renameHousehold(name) {
      state.household.name = name;
      save();
    },
    async joinRequests() { return []; },
    async answerJoin() {},
    async storePage() { throw new Error('Leer otras tiendas necesita el modo compartido'); },
    async privateJson(name) {
      try { return JSON.parse(localStorage.getItem('despensa-json-' + name) || 'null'); } catch { return null; }
    },
    async savePrivateJson(name, obj) { localStorage.setItem('despensa-json-' + name, JSON.stringify(obj)); },
    async exportData() {
      return JSON.stringify(state, null, 2);
    },
    async importData(json) {
      const data = JSON.parse(json);
      if (!data.household || !Array.isArray(data.items)) throw new Error('El archivo no es un respaldo de la despensa.');
      state = data;
      save();
    },
    async signIn() {},
    async signUp() { return { needsConfirmation: false }; },
    async signOut() {},
  };
}
