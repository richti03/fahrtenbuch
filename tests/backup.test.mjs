import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createBackup, readBackup, planRestore } from '../js/backup.js';
import { defaultData, saveData, validateData } from '../js/storage.js';
import { makeId, nextIndex } from '../js/fifo.js';
import { formatFuelDateTimeInput } from '../js/tanken.js';
import * as schema from '../js/supabase-schema.js';
globalThis.crypto ??= webcrypto;

function fixture() {
  const d = defaultData();
  d.einstellungen.tankvolumen = 60;
  d.favoriten = [{ type: 'address', label: 'A', adresse: 'Straße', brand: '' },
    { type: 'fuelStation', label: 'B', adresse: 'Ort', brand: 'Marke' }];
  d.tankvorgaenge = [{ datum: '2026-10-08', index: 1, id: '2026-10-08-01', lokaleKennung: 'tank-1',
    datumZeit: '2026-10-08T12:00:00Z', liter: 61, preisProLiter: 2, notizen: 'voll', vollgetankt: true, zielbestandLiter: 60 }];
  d.fahrten = [1, 2].map(index => ({ datum: '2026-10-09', index, id: makeId('2026-10-09', index),
    start: 'A', ziel: 'B', zwischenziele: ['C'], kilometer: 100, verbrauchPro100km: 8, notizen: 'Test' }));
  return saveData(d);
}
const restore = d => readBackup(JSON.stringify(createBackup(d)));

test('Alte und neue JSON-Dateien enthalten alle Daten, berechnete Beträge werden erneuert', () => {
  const d = fixture();
  d.fahrten[0].kosten = 0;
  for (const saved of [restore(d), readBackup(JSON.stringify(d))]) {
    assert.equal(saved.fahrten[0].kosten, 16);
    assert.equal(saved.fahrten.length, 3);
    assert.equal(saved.berechnung.kraftstoffbestand, 44);
    assert.equal(saved.einstellungen.tankvolumen, 60);
    assert.deepEqual(saved.favoriten, d.favoriten);
    assert.deepEqual(saved.fahrten[0].zwischenziele, ['C']);
  }
});

test('Defekte und unbekannte Sicherungen werden abgelehnt', () => {
  for (const source of ['{', '{}', '{"version":42}', JSON.stringify({...fixture(), favoriten: null})]) {
    assert.throws(() => readBackup(source));
  }
  for (const patch of [{datum:'2026-02-31'}, {kilometer:-1}, {zwischenziele:[{}]}]) {
    const d = fixture();
    Object.assign(d.fahrten[0], patch);
    assert.throws(() => restore(d));
  }
});

test('Bei Teilverlust nur die fehlende identische Fahrt ergänzen und neuere Favoriten behalten', () => {
  const d = fixture();
  const saved = restore(d);
  d.fahrten.shift();
  d.favoriten[0].adresse = 'Geändert';
  const plan = planRestore(saved, d);
  assert.deepEqual(plan.fahrten.map(f => f.index), [1]);
  assert.equal(plan.favoriten.length, 0);
  assert.equal(plan.conflicts.length, 1);
});

test('Wiederherstellung ohne Löschen, mit Abbruch, erneutem Import und Seitenlimit', async () => {
  const tables = { fahrten: [], tankvorgaenge: [], favoritenAdressen: [], favoritenTankstelle: [] };
  let fail = true;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'konto' } } }) },
    from(table) {
      return {
        select() { return this; },
        eq(key, value) { assert.equal(key, 'user_id'); assert.equal(value, 'konto'); return this; },
        limit() { return {}; },
        order() { return this; },
        range(start) { return { data: tables[table].slice(start, start+1), count: tables[table].length }; },
        insert(rows) {
          if (fail && table === 'tankvorgaenge') return {error:{message:'Offline'}};
          for (const row of rows) assert.equal(row.user_id, 'konto');
          tables[table].push(...rows);
          return {};
        },
      };
    },
  };
  const ctx = vm.createContext({ ...schema, createClient: () => client, SUPABASE_PUBLISHABLE_KEY:'', SUPABASE_URL:'',
    validateData, defaultData, makeId, nextIndex, formatFuelDateTimeInput, crypto:webcrypto });
  const source = readFileSync(new URL('../js/supabase-sync.js', import.meta.url), 'utf8');
  vm.runInContext(source.replace(/^import .*;\n/gm,'').replace(/export /g,''), ctx);
  const saved = restore(fixture());
  const load = async () => saveData(await ctx.loadRemoteData('konto'));
  const plan = planRestore(saved, await load());
  await assert.rejects(ctx.insertMissingData(plan, 'anderes'), /Anmeldung/);
  assert.equal(tables.fahrten.length, 0);
  await assert.rejects(ctx.insertMissingData(plan, 'konto'), /Offline/);
  fail = false;
  await ctx.insertMissingData(planRestore(saved, await load()), 'konto');
  const loaded = await load();
  assert.equal(loaded.berechnung.kraftstoffbestand, 44);
  assert.equal(tables.fahrten.length, 2);
  assert.equal(loaded.favoriten.length, 2);
  assert.deepEqual(planRestore(saved, loaded), {fahrten:[],tankvorgaenge:[],favoriten:[],conflicts:[]});
});
