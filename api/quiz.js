// Fonction Vercel : reçoit la photo de l'étiquette (ou le nom du vin),
// demande à Claude d'identifier le vin et renvoie un quiz de dégustation en JSON.
// La clé est lue dans la variable d'environnement ANTHROPIC_API_KEY (réglée sur Vercel).
import Anthropic from "@anthropic-ai/sdk";
import { readIndex, cleVin, dejaJoue } from "../lib/store.js";

const client = new Anthropic();
const MODEL = "claude-opus-5-5";

const str = { type: "string" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["erreur", "vin", "questions"],
  properties: {
    erreur: { type: "string", description: "Vide si tout va bien, sinon explication courte en français." },
    vin: {
      type: "object",
      additionalProperties: false,
      required: ["nom", "producteur", "pays", "region", "appellation", "cepages", "millesime", "couleur", "degre", "elevage", "aromes"],
      properties: {
        nom: str, producteur: str, pays: str, region: str, appellation: str, cepages: str,
        millesime: str, couleur: str, degre: str, elevage: str, aromes: str,
      },
    },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["categorie", "question", "options", "reponse", "explication", "fiabilite", "points"],
        properties: {
          categorie: str,
          question: str,
          options: { type: "array", items: str },
          reponse: { type: "integer" },
          explication: str,
          fiabilite: { type: "string", enum: ["sure", "probable"] },
          points: { type: "integer", enum: [1, 2, 3] },
        },
      },
    },
  },
};

function prompt(nom) {
  return `Tu es un sommelier expert et un animateur de jeu de dégustation à l'aveugle.
${nom ? `Le vin est : "${nom}".` : "La photo jointe montre l'étiquette (et peut-être la bouteille) d'un vin. Lis-la attentivement : nom, producteur, appellation, millésime, degré, mentions."}

Ta mission : identifier ce vin le plus précisément possible, puis préparer un quiz de 8 questions pour des joueurs qui le goûtent SANS voir la bouteille.

Règles de fiabilité (très important) :
- Ne t'appuie que sur des faits solides : ce qui est écrit sur l'étiquette, les règles officielles de l'appellation (cépages autorisés, zone), et le style typique reconnu de l'appellation et du producteur.
- Pour chaque question, "fiabilite" vaut "sure" si la réponse vient de l'étiquette ou d'une règle officielle, "probable" si elle vient du style typique (arômes, tanins, élevage non écrit...).
- N'invente jamais une note de dégustation précise de cette cuvée comme si tu la connaissais. Si tu ne reconnais pas la cuvée exacte, raisonne à partir de l'appellation.
- Si l'étiquette est illisible ou que ce n'est pas un vin, remplis "erreur" avec une explication courte, et laisse "questions" vide.

Questions : variées et jouables en goûtant. Couvre si possible : Couleur/robe, Pays, Région, Appellation, Cépage, Arômes, Bouche (tanins, acidité, sucre), Âge/millésime, Élevage (fût/cuve), Degré d'alcool. Va du plus facile au plus dur.
Chaque question a exactement 4 options courtes et plausibles (de vrais pièges de dégustateur, pas des réponses absurdes), une seule bonne. "reponse" est l'index (0 à 3) de la bonne option.
"points" : 1 (facile), 2 (moyen) ou 3 (expert).
"explication" (1 à 2 phrases) dit pourquoi, avec un indice qu'on peut retrouver dans le verre.
Nous sommes en ${new Date().getFullYear()} pour calculer l'âge.
Dans "vin", "nom" est le nom du vin ou de la cuvée tel qu'écrit sur l'étiquette, sans la couleur ni le millésime, et "producteur" le nom du domaine ou du château.
Tout en français. Laisse "" pour une info du vin que tu ne connais pas, et "erreur" à "" si tout va bien.`;
}

async function ask(content, withFallback) {
  const params = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content }],
  };
  if (withFallback) {
    // Si Claude refuse par erreur (filtre de sécurité trop zélé), l'API relance sur un autre modèle.
    return client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  }
  return client.messages.create(params);
}

export default async function handler(req, res) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ erreur: "La clé Claude (ANTHROPIC_API_KEY) n'est pas réglée sur Vercel." });
  }
  if (req.method !== "POST") return res.status(405).json({ erreur: "Méthode non autorisée.", cle: "ok" });

  const body = typeof req.body === "string" ? safeParse(req.body) : req.body || {};
  const image = typeof body.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
  const nom = typeof body.nom === "string" ? body.nom.trim().slice(0, 200) : "";
  if (!image && !nom) return res.status(400).json({ erreur: "Envoie une photo ou le nom du vin." });
  if (image.length > 4_000_000) return res.status(413).json({ erreur: "Photo trop lourde." });

  const content = [];
  if (image) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } });
  content.push({ type: "text", text: prompt(image ? "" : nom) });

  try {
    let msg;
    try {
      msg = await ask(content, true);
    } catch (e) {
      // Si l'option de secours n'est pas acceptée pour ce compte, on refait l'appel simple.
      if (e && e.status === 400 && /fallback/i.test(String(e.message))) msg = await ask(content, false);
      else throw e;
    }
    if (msg.stop_reason === "refusal") return res.status(422).json({ erreur: "Claude a refusé d'analyser cette image." });
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const data = safeParse(text);
    if (!data) return res.status(502).json({ erreur: "Réponse illisible, réessaie." });
    // Ce vin a-t-il déjà été joué ? (l'historique ne doit jamais bloquer la partie)
    data.deja = [];
    if (!data.erreur && data.vin && process.env.BLOB_READ_WRITE_TOKEN) {
      try { data.deja = dejaJoue(await readIndex(), cleVin(data.vin)); } catch {}
    }
    return res.status(200).json(data);
  } catch (e) {
    const status = e && e.status;
    console.error("Erreur Claude", status, e && e.message);
    const erreur =
      status === 401 ? "La clé Claude est invalide. Vérifie ANTHROPIC_API_KEY sur Vercel."
      : status === 429 ? "Trop de demandes d'un coup. Attends une minute."
      : status === 400 && /credit|billing/i.test(String(e.message)) ? "Plus de crédit sur le compte Claude (console.anthropic.com > Billing)."
      : "Claude n'a pas répondu correctement. Réessaie.";
    return res.status(status === 429 ? 429 : 502).json({ erreur });
  }
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}
