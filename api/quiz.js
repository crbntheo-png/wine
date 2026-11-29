// Ancienne entrée (réponse directe, sans tâche de fond). Gardée pour compatibilité :
// l'appli utilise maintenant /api/scan, qui continue même si on quitte la page.
import { lireDemande, generer, safeParse } from "../lib/generate.js";

export default async function handler(req, res) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ erreur: "La clé Claude (ANTHROPIC_API_KEY) n'est pas réglée sur Vercel." });
  }
  if (req.method !== "POST") return res.status(405).json({ erreur: "Méthode non autorisée.", cle: "ok" });
  const body = typeof req.body === "string" ? safeParse(req.body) : req.body || {};
  const d = lireDemande(body);
  if (d.erreur) return res.status(d.status).json({ erreur: d.erreur });
  const r = await generer(d);
  return res.status(r.status).json(r.body);
}
