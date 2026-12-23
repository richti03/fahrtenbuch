import { validateData, saveData } from "./storage.js";
import { makeId } from "./fifo.js";

export function createBackup(data) {
  return {
    format: "fahrtenbuch", version: 1, erstelltAm: new Date().toISOString(),
    fahrten: data.fahrten, tankvorgaenge: data.tankvorgaenge,
    favoriten: data.favoriten, einstellungen: data.einstellungen, berechnung: data.berechnung,
  };
}

const number = n => Number.isFinite(n) && n >= 0;
const positiveIndex = n => Number.isSafeInteger(n) && n > 0;
const text = s => typeof s === "string";
const optionalText = s => s == null || text(s);
const flag = b => b == null || typeof b === "boolean";
const timestamp = s => s == null || (text(s) && Number.isFinite(Date.parse(s)));

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function checkRecord(row, name) {
  check(row && text(row.datum) && /^\d{4}-\d{2}-\d{2}$/.test(row.datum)
    && timestamp(row.datum) && new Date(row.datum).toISOString().startsWith(row.datum)
    && positiveIndex(row.index) && (row.berechnungsPosition == null || positiveIndex(row.berechnungsPosition))
    && timestamp(row.createdAt) && optionalText(row.notizen), name + " ist ungültig.");
}

export function readBackup(source) {
  let raw;
  try { raw = JSON.parse(source); }
  catch { throw new Error("Die Datei enthält kein gültiges JSON."); }
  check(raw && ((raw.format == null && raw.version == null) ||
    (raw.format === "fahrtenbuch" && raw.version === 1)), "Unbekanntes Sicherungsformat.");
  const settings = raw.einstellungen;
  check(settings && number(settings.tankvolumen) && text(settings.waehrung)
    && /^[A-Za-z]{3}$/.test(settings.waehrung) && typeof settings.darkMode === "boolean",
    "Die Einstellungen fehlen oder sind ungültig.");
  check([raw.fahrten, raw.tankvorgaenge, raw.favoriten].every(Array.isArray),
    "Die Sicherung ist unvollständig.");
  for (const [i, trip] of raw.fahrten.entries()) {
    check(trip && flag(trip.istKorrektur), "Ungültige Fahrt.");
    if (trip.istKorrektur) continue; // Generated again from the full-tank records.
    checkRecord(trip, "Fahrt " + (i + 1));
    check(number(trip.kilometer) && number(trip.verbrauchPro100km) && optionalText(trip.start)
      && optionalText(trip.ziel) && flag(trip.fehlbestandAusgleichen)
      && Array.isArray(trip.zwischenziele ?? []) && (trip.zwischenziele ?? []).every(text),
      "Ungültige Fahrtdaten in Zeile " + (i + 1));
    trip.id = makeId(trip.datum, trip.index);
  }
  const ids = new Set();
  const tankKeys = new Set();
  for (const [i, tank] of raw.tankvorgaenge.entries()) {
    checkRecord(tank, "Tankung " + (i + 1));
    tank.id = makeId(tank.datum, tank.index);
    check(!ids.has(tank.id) && !tankKeys.has(tank.lokaleKennung) && !tank.istKorrektur && timestamp(tank.datumZeit)
      && number(tank.liter) && number(tank.preisProLiter) && optionalText(tank.ort)
      && flag(tank.vollgetankt) && (!tank.vollgetankt || number(tank.zielbestandLiter))
      && (tank.lokaleKennung == null || (text(tank.lokaleKennung) && /^[\w.-]+$/.test(tank.lokaleKennung))),
      "Ungültige Tankdaten in Zeile " + (i + 1));
    ids.add(tank.id);
    if (tank.lokaleKennung) tankKeys.add(tank.lokaleKennung);
  }
  for (const fav of raw.favoriten) {
    check(fav && ["address", "fuelStation"].includes(fav.type ?? "address")
      && text(fav.label) && fav.label.trim() && text(fav.adresse) && fav.adresse.trim()
      && optionalText(fav.brand), "Ungültiger Favorit.");
  }
  return saveData(validateData({
    fahrten: raw.fahrten.filter(t => !t.istKorrektur), tankvorgaenge: raw.tankvorgaenge,
    favoriten: raw.favoriten, einstellungen: { tankvolumen: settings.tankvolumen,
      waehrung: settings.waehrung, darkMode: settings.darkMode, initialized: true },
  }));
}

// Match equal entries one at a time so two identical trips remain two trips.
function missing(saved, current, fields, identity, conflicts) {
  const available = new Map();
  const keys = new Set(current.map(identity));
  const signature = row => JSON.stringify(fields(row));
  // Reserve exact matches before falling back to content for older exports.
  const exact = new Map(current.map(row => [identity(row), signature(row)]));
  const unmatched = saved.filter(row => {
    const id = identity(row);
    if (exact.get(id) !== signature(row)) return true;
    exact.delete(id);
    return false;
  });
  for (const key of exact.values()) {
    available.set(key, (available.get(key) || 0) + 1);
  }
  return unmatched.filter(row => {
    const key = signature(row);
    if (available.get(key)) {
      available.set(key, available.get(key) - 1);
      return false;
    }
    const id = identity(row);
    if (keys.has(id)) {
      conflicts.push(id);
      return false;
    }
    keys.add(id);
    return true;
  });
}

export function planRestore(saved, current) {
  const conflicts = [];
  const trips = data => data.fahrten.filter(t => !t.istKorrektur);
  const fahrten = missing(trips(saved), trips(current),
    t => [t.datum, t.start || "", t.ziel || "", t.zwischenziele || [], t.kilometer,
      t.verbrauchPro100km, t.notizen || "", !!t.fehlbestandAusgleichen],
    t => t.datum + "/" + t.berechnungsPosition, conflicts);
  const tankvorgaenge = missing(saved.tankvorgaenge, current.tankvorgaenge,
    t => [t.datumZeit ? Date.parse(t.datumZeit) : Date.parse(t.datum), t.liter, t.preisProLiter,
      t.ort || "", t.notizen || "", !!t.vollgetankt, t.vollgetankt ? t.zielbestandLiter : null],
    t => t.lokaleKennung, conflicts);
  const favoriten = missing(saved.favoriten, current.favoriten,
    f => [f.type, f.label, f.adresse, f.brand || ""], f => f.type + "/" + f.label, conflicts);
  return { fahrten, tankvorgaenge, favoriten, conflicts };
}
