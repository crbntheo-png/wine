// Historique des parties, rangé dans le stockage privé Vercel Blob.
// - parties/<id>.json : une partie complète (vin, quiz, réponses de chacun, scores)
// - index.json        : la liste résumée de toutes les parties (pour l'écran Historique)
import { put, get, list } from "@vercel/blob";

const INDEX = "index.json";

// Pour les tests sur ordinateur : STOCKAGE_LOCAL=<dossier> remplace Vercel Blob par des fichiers.
const LOCAL = process.env.STOCKAGE_LOCAL || "";
async function fsMod() { return { fs: await import("node:fs/promises"), path: await import("node:path") }; }

async function readJson(pathname) {
  if (LOCAL) {
    const { fs, path } = await fsMod();
    try { return JSON.parse(await fs.readFile(path.join(LOCAL, pathname), "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
  }
  const r = await get(pathname, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  return new Response(r.stream).json();
}

async function writeJson(pathname, data) {
  if (LOCAL) {
    const { fs, path } = await fsMod();
    const f = path.join(LOCAL, pathname);
    await fs.mkdir(path.dirname(f), { recursive: true });
    return fs.writeFile(f, JSON.stringify(data));
  }
  await put(pathname, JSON.stringify(data), {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

async function listParties() {
  if (LOCAL) {
    const { fs, path } = await fsMod();
    try { return (await fs.readdir(path.join(LOCAL, "parties"))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); } catch { return []; }
  }
  const ids = [];
  let cursor;
  do {
    const page = await list({ prefix: "parties/", cursor, limit: 1000 });
    for (const b of page.blobs) ids.push(b.pathname.slice(8, -5));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return ids;
}

// Liste résumée. Elle se répare toute seule : si une partie existe mais manque dans la liste
// (deux parties enregistrées au même moment, par exemple), elle est rajoutée.
export async function readIndex() {
  let idx = [];
  try {
    const lu = await readJson(INDEX);
    idx = Array.isArray(lu) ? lu : [];
  } catch {
    return [];
  }
  try {
    const connus = new Set(idx.map((e) => e.id));
    const manquants = (await listParties()).filter((id) => !connus.has(id));
    if (manquants.length) {
      for (const id of manquants.slice(0, 30)) {
        const p = await readPartie(id);
        if (p) idx.push(resumeDe(p));
      }
      idx.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      await writeJson(INDEX, idx);
    }
  } catch (e) {
    console.error("Réparation de l'historique", e && e.message);
  }
  return idx;
}

export function resumeDe(partie) {
  const classement = Object.entries(partie.scores || {}).sort((x, y) => y[1] - x[1]);
  const vals = Object.values(partie.notes || {});
  return {
    id: partie.id,
    ref: partie.ref || "",
    origine: partie.origine || "appli",
    date: partie.date,
    cle: partie.cle,
    nom: partie.vin?.nom || "Vin sans nom",
    producteur: partie.vin?.producteur || "",
    millesime: partie.vin?.millesime || "",
    appellation: partie.vin?.appellation || "",
    mode: partie.mode,
    source: partie.source,
    classement,
    total: partie.total,
    moyenne: vals.length ? Math.round(vals.reduce((t, v) => t + v, 0) / vals.length) : null,
    miniature: partie.miniature || "",
  };
}

export async function readPartie(id) {
  if (!/^[a-z0-9-]{8,80}$/.test(id)) return null;
  try { return await readJson(`parties/${id}.json`); } catch { return null; }
}

// Une partie envoyée deux fois (réseau qui coupe, nouvel essai) n'est enregistrée qu'une fois grâce à "ref".
export async function trouverParRef(ref) {
  if (!ref) return null;
  const idx = await readIndex();
  return idx.find((e) => e.ref === ref) || null;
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

// Scans en tâche de fond
export async function lireJob(id) {
  return readJson(`jobs/${id}.json`);
}
export async function ecrireJob(id, data) {
  await writeJson(`jobs/${id}.json`, data);
}

// Petit cache générique (photos de bouteilles...)
export async function lireCache(chemin) {
  return readJson(chemin);
}
export async function ecrireCache(chemin, data) {
  await writeJson(chemin, data);
}
