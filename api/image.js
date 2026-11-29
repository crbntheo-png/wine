// Photo propre de la bouteille pour une dégustation déjà jouée.
// POST /api/image {nom, producteur?, millesime?, appellation?, cle?}  (ou GET avec les mêmes paramètres)
//   -> { image: "https://..." | null }
// Gardée en cache par vin : une même bouteille ne coûte qu'une fois.
import { imagePourVin } from "../lib/image.js";
import { safeParse } from "../lib/generate.js";
import { cors } from "../lib/cors.js";

const txt = (v, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.STOCKAGE_LOCAL) {
    return res.status(500).json({ erreur: "Le stockage n'est pas branché sur Vercel." });
  }
  if (req.method !== "POST" && req.method !== "GET") return res.status(405).json({ erreur: "Méthode non autorisée." });
  const b = req.method === "GET" ? req.query || {} : (typeof req.body === "string" ? safeParse(req.body) : req.body) || {};
  const demande = { nom: txt(b.nom), producteur: txt(b.producteur), millesime: txt(b.millesime, 20), appellation: txt(b.appellation), cle: txt(b.cle, 200) };
  if (!demande.nom && !demande.producteur && !demande.cle) return res.status(400).json({ erreur: "Donne au moins le nom du vin." });
  try {
    const r = await imagePourVin(demande);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(r);
  } catch (e) {
    console.error("Photo", e && e.message);
    return res.status(200).json({ image: null });
  }
}
