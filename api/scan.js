// Scan en tâche de fond : le scan continue même si on quitte la page ou l'appli.
// POST /api/scan  { image | nom }  -> { job }          (répond tout de suite, le travail continue sur le serveur)
// GET  /api/scan?job=<id>          -> { statut: "en_cours" | "pret" | "erreur", resultat?, erreur? }
// Le résultat reste gardé 7 jours : on peut revenir le chercher depuis n'importe quel téléphone.
import { waitUntil } from "@vercel/functions";
import { randomUUID } from "node:crypto";
import { lireDemande, generer, safeParse } from "../lib/generate.js";
import { lireJob, ecrireJob } from "../lib/store.js";
import { cors } from "../lib/cors.js";

const DUREE_MAX_MS = 3 * 60 * 1000; // au-delà, un scan "en cours" est considéré comme interrompu

export default async function handler(req, res) {
  if (cors(req, res)) return;
  if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.STOCKAGE_LOCAL) {
    return res.status(500).json({ erreur: "Le stockage n'est pas branché sur Vercel." });
  }

  if (req.method === "GET") {
    const id = typeof req.query?.job === "string" ? req.query.job : "";
    if (!/^[a-f0-9-]{36}$/.test(id)) return res.status(400).json({ erreur: "Numéro de scan invalide." });
    const job = await lireJob(id).catch(() => null);
    if (!job) return res.status(404).json({ statut: "erreur", erreur: "Scan introuvable." });
    if (job.statut === "en_cours" && Date.now() - Date.parse(job.debut) > DUREE_MAX_MS) {
      return res.status(200).json({ ...job, statut: "erreur", erreur: "Le scan a été interrompu. Relance-le." });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(job);
  }

  if (req.method !== "POST") return res.status(405).json({ erreur: "Méthode non autorisée." });
  const body = typeof req.body === "string" ? safeParse(req.body) : req.body || {};
  const d = lireDemande(body);
  if (d.erreur) return res.status(d.status).json({ erreur: d.erreur });

  const id = randomUUID();
  const debut = new Date().toISOString();
  await ecrireJob(id, { id, statut: "en_cours", debut, source: d.image ? "photo" : "nom", nom: d.nom });

  // Le travail continue après la réponse, même si le téléphone se met en veille ou quitte la page.
  waitUntil(
    (async () => {
      const r = await generer(d);
      const fin = new Date().toISOString();
      const ok = r.status === 200 && r.body && !r.body.erreur;
      await ecrireJob(id, ok
        ? { id, statut: "pret", debut, fin, source: d.image ? "photo" : "nom", nom: d.nom, resultat: r.body }
        : { id, statut: "erreur", debut, fin, source: d.image ? "photo" : "nom", nom: d.nom,
            erreur: r.body?.erreur ? (r.status === 200 ? "Claude n'a pas pu identifier le vin : " + r.body.erreur : r.body.erreur) : "Le scan a échoué." });
    })().catch((e) => console.error("Scan en tâche de fond", e && e.message))
  );

  return res.status(202).json({ job: id, statut: "en_cours" });
}
