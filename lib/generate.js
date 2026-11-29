// Le "moteur" du jeu : à partir d'une photo d'étiquette (ou du nom du vin), Claude identifie le vin,
// se documente sur Internet et prépare un quiz de dégustation en JSON.
// Utilisé par l'appli À l'aveugle et par la Garderie. Clé : variable d'environnement ANTHROPIC_API_KEY (Vercel).
import Anthropic from "@anthropic-ai/sdk";
import { readIndex, cleVin, dejaJoue } from "./store.js";
import { imagePourScan } from "./image.js";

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
  return `Tu es un sommelier expert et l'animateur d'un jeu de dégustation entre amis.
${nom ? `Le vin est : "${nom}".` : "La photo jointe montre l'étiquette (et peut-être la bouteille) d'un vin. Lis-la attentivement : nom, producteur, appellation, millésime, degré, mentions."}

Étape 1 - Identifier le vin le plus précisément possible.

Étape 2 - Te documenter avec l'outil de recherche web (2 à 4 recherches) : fiche technique du producteur pour cette cuvée et ce millésime, notes de dégustation de critiques ou de guides (Revue du vin de France, Bettane+Desseauve, Decanter, Wine Spectator, Jancis Robinson, Hachette...), avis de cavistes et de dégustateurs (Vivino, Wine-Searcher...). Cherche : profil aromatique, sucrosité, acidité, tanins, corps, élevage, évolution, potentiel de garde.

Étape 3 - Préparer un quiz de 8 questions. IMPORTANT : tous les joueurs VOIENT la bouteille et l'étiquette. Ne pose donc JAMAIS de question dont la réponse est écrite sur l'étiquette ou se déduit en la lisant : pas de millésime, pas d'âge en années, pas de région, pas de pays, pas d'appellation, pas de producteur, pas de degré d'alcool, pas de cépage si l'étiquette ou l'appellation le donne.
Pose uniquement des questions de DÉGUSTATION, qu'on tranche en regardant le vin dans le verre, en le sentant et en le goûtant. Pioche parmi :
- Robe : intensité de la couleur, reflets (violacés = jeune, tuilés = évolué), limpidité, larmes.
- Nez : famille d'arômes dominante (fruits rouges, fruits noirs, fruits confits, agrumes, fleurs, épices, boisé, minéral, animal, sous-bois...), fruit frais ou cuit, intensité.
- Bouche : sec / demi-sec / moelleux, fruité ou non, acidité (vive, équilibrée, molle), tanins (absents, soyeux, fermes, asséchants), corps (léger, moyen, puissant), sensation d'alcool (chaleur), boisé perceptible ou non.
- Finale : longueur (courte, moyenne, longue), arôme qui reste en fin de bouche.
- Évolution : vin encore jeune, à son apogée ou évolué ; potentiel de garde.
- Accord mets : le plat qui irait le mieux (une seule question de ce type maximum).
Chaque question a exactement 4 options courtes, concrètes et plausibles, une seule bonne. Les options doivent se distinguer en goûtant (pas de nuances impossibles à sentir). "reponse" est l'index (0 à 3) de la bonne option.
"points" : 1 (facile), 2 (moyen) ou 3 (expert). Va du plus facile au plus dur.
"explication" (1 à 2 phrases) : pourquoi, et ce qu'il faut chercher dans le verre pour le sentir.
"fiabilite" : "sure" si la réponse est confirmée par la fiche technique ou par des notes de dégustation trouvées pour cette cuvée, "probable" si elle repose seulement sur le style typique de l'appellation ou du producteur.
N'invente jamais une note de dégustation : si tu ne trouves rien sur la cuvée exacte, raisonne à partir de l'appellation et mets "probable".

Si l'étiquette est illisible ou que ce n'est pas un vin, remplis "erreur" avec une explication courte et laisse "questions" vide.
Dans "vin", "nom" est le nom du vin ou de la cuvée tel qu'écrit sur l'étiquette, sans la couleur ni le millésime, et "producteur" le nom du domaine ou du château. "aromes" résume le profil de dégustation (nez et bouche) en une ou deux phrases.
Nous sommes en ${new Date().getFullYear()}.
Tout en français. Laisse "" pour une info du vin que tu ne connais pas, et "erreur" à "" si tout va bien.
Ta réponse finale est uniquement l'objet JSON demandé.`;
}

const TOOLS = [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }];

async function ask(content, withFallback) {
  const messages = [{ role: "user", content }];
  let msg;
  // La recherche web tourne côté serveur Claude ; si elle s'interrompt (pause_turn), on relance pour qu'elle reprenne.
  for (let tour = 0; tour < 4; tour++) {
    const params = {
      model: MODEL,
      max_tokens: 16000,
      tools: TOOLS,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages,
    };
    msg = withFallback
      // Si Claude refuse par erreur (filtre de sécurité trop zélé), l'API relance sur un autre modèle.
      ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await client.messages.create(params);
    if (msg.stop_reason !== "pause_turn") break;
    messages.splice(1, messages.length - 1, { role: "assistant", content: msg.content });
  }
  return { msg, history: messages };
}

// Les pages web réellement consultées par Claude, pour les afficher comme sources.
function sourcesDe(blocks) {
  const vues = new Map();
  for (const b of blocks || []) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) {
        if (r && r.type === "web_search_result" && typeof r.url === "string" && r.url.startsWith("https://") && !vues.has(r.url)) {
          vues.set(r.url, { url: r.url, titre: String(r.title || "").slice(0, 160) });
        }
      }
    }
  }
  return [...vues.values()].slice(0, 12);
}

// Lit la demande (photo en base64 ou nom). Renvoie { erreur, status } si elle est invalide.
export function lireDemande(body) {
  const image = typeof body?.image === "string" ? body.image.replace(/^data:image\/\w+;base64,/, "") : "";
  const nom = typeof body?.nom === "string" ? body.nom.trim().slice(0, 200) : "";
  if (!image && !nom) return { status: 400, erreur: "Envoie une photo ou le nom du vin." };
  if (image.length > 4_000_000) return { status: 413, erreur: "Photo trop lourde." };
  return { image, nom };
}

// Génère le quiz. Renvoie toujours { status, body } (jamais d'exception).
export async function generer({ image, nom }) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return { status: 500, body: { erreur: "La clé Claude (ANTHROPIC_API_KEY) n'est pas réglée sur Vercel." } };
  }
  const content = [];
  if (image) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } });
  content.push({ type: "text", text: prompt(image ? "" : nom) });

  try {
    let res1;
    try {
      res1 = await ask(content, true);
    } catch (e) {
      // Si l'option de secours n'est pas acceptée pour ce compte, on refait l'appel simple.
      if (e && e.status === 400 && /fallback/i.test(String(e.message))) res1 = await ask(content, false);
      else throw e;
    }
    const msg = res1.msg;
    const consultes = sourcesDe([...res1.history.flatMap((m) => (Array.isArray(m.content) ? m.content : [])), ...msg.content]);
    if (msg.stop_reason === "refusal") return { status: 422, body: { erreur: "Claude a refusé d'analyser cette image." } };
    const textBlocks = msg.content.filter((b) => b.type === "text");
    // Avec la recherche web, la réponse peut contenir du texte avant le JSON : on garde le dernier bloc lisible.
    let data = null;
    for (let i = textBlocks.length - 1; i >= 0 && !data; i--) data = safeParse(textBlocks[i].text);
    if (!data) data = safeParse(textBlocks.map((b) => b.text).join(""));
    if (!data) return { status: 502, body: { erreur: "Réponse illisible, réessaie." } };
    data.sources = consultes;
    // Ce vin a-t-il déjà été joué ? (l'historique ne doit jamais bloquer la partie)
    data.deja = [];
    if (!data.erreur && data.vin && (process.env.BLOB_READ_WRITE_TOKEN || process.env.STOCKAGE_LOCAL)) {
      try { data.cle = cleVin(data.vin); data.deja = dejaJoue(await readIndex(), data.cle); } catch {}
    }
    // Photo propre de la bouteille, prise sur les pages produit trouvées (aucun crédit Claude en plus).
    if (!data.erreur && data.vin) {
      data.vin.image = null;
      try { data.vin.image = await imagePourScan(data); } catch {}
    }
    return { status: 200, body: data };
  } catch (e) {
    const status = e && e.status;
    console.error("Erreur Claude", status, e && e.message);
    const erreur =
      status === 401 ? "La clé Claude est invalide. Vérifie ANTHROPIC_API_KEY sur Vercel."
      : status === 429 ? "Trop de demandes d'un coup. Attends une minute."
      : status === 400 && /credit|billing/i.test(String(e.message)) ? "Plus de crédit sur le compte Claude (console.anthropic.com > Billing)."
      : "Claude n'a pas répondu correctement. Réessaie.";
    return { status: status === 429 ? 429 : 502, body: { erreur } };
  }
}

export function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}
