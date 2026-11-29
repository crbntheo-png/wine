// Historique des parties, rangé dans le stockage privé Vercel Blob.
// - parties/<id>.json : une partie complète (vin, quiz, réponses de chacun, scores)
// - index.json        : la liste résumée de toutes les parties (pour l'écran Historique)
import { put, get } from "@vercel/blob";

const INDEX = "index.json";

async function readJson(pathname) {
  const r = await get(pathname, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  return new Response(r.stream).json();
}

async function writeJson(pathname, data) {
  await put(pathname, JSON.stringify(data), {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

export async function readIndex() {
  try {
    const idx = await readJson(INDEX);
    return Array.isArray(idx) ? idx : [];
  } catch {
    return [];
  }
}

export async function readPartie(id) {
  if (!/^[a-z0-9-]{8,80}$/.test(id)) return null;
  try { return await readJson(`parties/${id}.json`); } catch { return null; }
}

export async function savePartie(partie, resume) {
  await writeJson(`parties/${partie.id}.json`, partie);
  // Lecture stricte : si l'historique est momentanément illisible, on n'écrase surtout pas la liste.
  const lu = await readJson(INDEX);
  const idx = Array.isArray(lu) ? lu : [];
  const next = [resume, ...idx.filter((e) => e.id !== resume.id)];
  await writeJson(INDEX, next);
  return resume;
}

// Clé qui identifie un vin : producteur + cuvée + millésime, sans accents, sans ponctuation
// et sans les mots génériques ("château", "rouge", "grand vin"...), pour que
// "Château Musar" et "Chateau Musar rouge" donnent la même clé.
const MOTS_VIDES = new Set(("chateau domaine domaines clos mas cave caves maison famille cuvee vin vins grand grands cru crus " +
  "rouge rouges blanc blancs rose roses red white wine aoc aop igp doc docg de du des d la le les l et en sur sous " +
  "mis bouteille propriete proprietaire recoltant cellier vignerons vignoble estate bodega bodegas tenuta weingut").split(" "));
const mots = (s) =>
  String(s || "")
    .replace(/\(.*?\)/g, " ")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
    .split(" ").filter((m) => m && !MOTS_VIDES.has(m) && !/^\d{4}$/.test(m));

export function cleVin(vin) {
  const prod = mots(vin?.producteur);
  const cuvee = mots(vin?.nom).filter((m) => !prod.includes(m));
  const millesime = (String(vin?.millesime || "").match(/\d{4}/) || ["nv"])[0];
  return [prod.join(" "), cuvee.join(" "), millesime].join("|");
}

export async function saveNotes(id, notes) {
  const partie = await readPartie(id);
  if (!partie) return null;
  partie.notes = notes;
  const vals = Object.values(notes);
  const moyenne = vals.length ? Math.round(vals.reduce((t, v) => t + v, 0) / vals.length) : null;
  await writeJson(`parties/${partie.id}.json`, partie);
  const lu = await readJson(INDEX);
  const idx = Array.isArray(lu) ? lu : [];
  await writeJson(INDEX, idx.map((e) => (e.id === id ? { ...e, moyenne } : e)));
  return { id, notes, moyenne };
}

export function dejaJoue(idx, cle) {
  return idx.filter((e) => e.cle === cle).slice(0, 10);
}
