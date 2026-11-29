// GET  /api/historique        -> liste résumée des parties (la plus récente en premier)
// GET  /api/historique?id=... -> une partie complète
// POST /api/historique        -> enregistre une partie terminée
import { readIndex, readPartie, savePartie, saveNotes, cleVin } from "../lib/store.js";

const MAX_BYTES = 600_000;

export default async function handler(req, res) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ erreur: "Le stockage de l'historique n'est pas branché sur Vercel." });
  }
  try {
    if (req.method === "GET") {
      const id = typeof req.query?.id === "string" ? req.query.id : "";
      if (id) {
        const p = await readPartie(id);
        return p ? res.status(200).json(p) : res.status(404).json({ erreur: "Partie introuvable." });
      }
      return res.status(200).json(await readIndex());
    }

    if (req.method === "POST") {
      const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
      if (raw.length > MAX_BYTES) return res.status(413).json({ erreur: "Partie trop lourde à enregistrer." });
      const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
      // Mise à jour des notes (en %) d'une partie déjà enregistrée
      if (b.id && b.notes && !b.vin) {
        const notes = {};
        for (const [p, n] of Object.entries(b.notes).slice(0, 20)) {
          const v = Math.round(Number(n));
          if (Number.isFinite(v) && v >= 0 && v <= 100) notes[txt(p, 30)] = v;
        }
        const r = await saveNotes(String(b.id), notes);
        return r ? res.status(200).json(r) : res.status(404).json({ erreur: "Partie introuvable." });
      }
      const partie = nettoyer(b);
      if (!partie) return res.status(400).json({ erreur: "Partie incomplète, rien n'a été enregistré." });

      const classement = Object.entries(partie.scores).sort((x, y) => y[1] - x[1]);
      const resume = {
        id: partie.id,
        date: partie.date,
        cle: partie.cle,
        nom: partie.vin.nom || "Vin sans nom",
        producteur: partie.vin.producteur || "",
        millesime: partie.vin.millesime || "",
        appellation: partie.vin.appellation || "",
        mode: partie.mode,
        source: partie.source,
        classement,
        total: partie.total,
        miniature: partie.miniature,
      };
      await savePartie(partie, resume);
      return res.status(200).json(resume);
    }

    return res.status(405).json({ erreur: "Méthode non autorisée." });
  } catch (e) {
    console.error("Erreur historique", e && e.message);
    return res.status(502).json({ erreur: "L'historique ne répond pas. Réessaie." });
  }
}

const txt = (v, n = 300) => String(v ?? "").slice(0, n);
const img = (v, n) => (typeof v === "string" && v.startsWith("data:image/jpeg;base64,") && v.length < n ? v : "");

function nettoyer(b) {
  if (!b || !b.vin || !Array.isArray(b.questions) || !Array.isArray(b.joueurs) || !b.joueurs.length) return null;
  const date = new Date().toISOString();
  const vin = {};
  for (const k of ["nom", "producteur", "pays", "region", "appellation", "cepages", "millesime", "couleur", "degre", "elevage", "aromes"]) vin[k] = txt(b.vin[k]);
  const cle = cleVin(vin);
  const slug = cle.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "vin";
  const id = `${date.replace(/[^0-9]/g, "").slice(0, 14)}-${slug}`;
  const joueurs = b.joueurs.slice(0, 20).map((p) => txt(p, 30));
  const questions = b.questions.slice(0, 15).map((q) => ({
    categorie: txt(q.categorie, 40),
    question: txt(q.question),
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 6).map((o) => txt(o, 200)),
    reponse: Number(q.reponse) | 0,
    explication: txt(q.explication, 600),
    fiabilite: q.fiabilite === "sure" ? "sure" : "probable",
    points: [1, 2, 3].includes(Number(q.points)) ? Number(q.points) : 1,
    // mode "tous" : quelle option chaque joueur a choisie ; mode "chef" : qui a trouvé
    choix: q.choix && typeof q.choix === "object" ? Object.fromEntries(Object.entries(q.choix).slice(0, 20).map(([p, i]) => [txt(p, 30), Number(i) | 0])) : {},
    trouve: Array.isArray(q.trouve) ? q.trouve.slice(0, 20).map((p) => txt(p, 30)) : [],
  }));
  const scores = {};
  for (const p of joueurs) scores[p] = Number(b.scores?.[p]) || 0;
  return {
    id, date, cle, vin, questions, joueurs, scores,
    mode: b.mode === "chef" ? "chef" : "tous",
    chef: b.mode === "chef" ? txt(b.chef, 30) : "",
    reveal: b.reveal === "fin" ? "fin" : "chaque",
    source: ["photo", "nom", "rejeu"].includes(b.source) ? b.source : "nom",
    nomTape: txt(b.nomTape, 200),
    total: Number(b.total) || 0,
    sources: (Array.isArray(b.sources) ? b.sources : [])
      .filter((x) => x && typeof x.url === "string" && x.url.startsWith("https://"))
      .slice(0, 12).map((x) => ({ url: txt(x.url, 500), titre: txt(x.titre, 160) })),
    notes: {},
    photo: img(b.photo, 400_000),
    miniature: img(b.miniature, 20_000),
  };
}
