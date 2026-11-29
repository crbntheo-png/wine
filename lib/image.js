// Photo "propre" de la bouteille : on ne laisse pas Claude inventer une adresse d'image.
// On lit les vraies pages produit (cavistes, domaine) trouvées pendant la recherche, on y prend
// l'image annoncée par la page (og:image / JSON-LD), et on vérifie que c'est bien une image.
// Résultat gardé en cache par vin : une même bouteille ne coûte qu'une fois.
import Anthropic from "@anthropic-ai/sdk";
import { lireCache, ecrireCache, readIndex, readPartie, cleVin } from "./store.js";

const UA = "Mozilla/5.0 (compatible; AlAveugleBot/1.0)";
// Pages qui donnent rarement une photo de bouteille (logos, étiquettes d'utilisateurs, pages bloquées)
const SITES_EVITES = /(wikipedia\.org|wikimedia|cellartracker\.com|wine-searcher\.com|facebook\.com|instagram\.com|youtube\.com|reddit\.com|substack\.com)/i;
const IMAGES_EVITEES = /(logo|favicon|placeholder|default|sprite|banner|avatar|icon|social|share-image|og-default)/i;

async function lireTexte(url, ms, maxOctets) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, redirect: "follow", signal: ctrl.signal });
    if (!r.ok || !/text\/html/i.test(r.headers.get("content-type") || "")) return null;
    const reader = r.body.getReader();
    let html = "", total = 0;
    while (total < maxOctets) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      html += new TextDecoder().decode(value, { stream: true });
    }
    try { reader.cancel(); } catch {}
    return html;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Extrait les images annoncées par une page produit, de la plus fiable à la moins fiable.
export function imagesDeLaPage(html, base) {
  const out = [];
  const abs = (u) => { try { return new URL(u.replace(/&amp;/g, "&"), base).href.replace(/^http:\/\//, "https://"); } catch { return null; } };
  const meta = (attr, name) => {
    const re1 = new RegExp(`<meta[^>]+${attr}=["']${name}["'][^>]*content=["']([^"']+)["']`, "i");
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*${attr}=["']${name}["']`, "i");
    return (html.match(re1) || html.match(re2) || [])[1];
  };
  // JSON-LD Product.image (souvent la photo produit sur fond blanc)
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (o) => {
        if (!o || typeof o !== "object") return;
        if (Array.isArray(o)) return o.forEach(walk);
        const type = [].concat(o["@type"] || []).join(" ");
        if (/Product/i.test(type) && o.image) {
          const im = [].concat(o.image)[0];
          const u = typeof im === "string" ? im : im && (im.url || im.contentUrl);
          if (u) out.push(abs(u));
        }
        Object.values(o).forEach(walk);
      };
      walk(JSON.parse(m[1].trim()));
    } catch {}
  }
  for (const u of [meta("property", "og:image:secure_url"), meta("property", "og:image"), meta("name", "twitter:image"), meta("property", "twitter:image")]) {
    if (u) out.push(abs(u));
  }
  return [...new Set(out.filter((u) => u && u.startsWith("https://") && !IMAGES_EVITEES.test(u)))];
}

async function estUneImage(url, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow", signal: ctrl.signal });
    const type = r.headers.get("content-type") || "";
    const taille = Number(r.headers.get("content-length") || 0);
    try { r.body?.cancel(); } catch {}
    return r.ok && /^image\/(jpeg|png|webp|avif|gif)/i.test(type) && (taille === 0 || taille > 4000);
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

// Cherche une photo de bouteille parmi des pages (les sources trouvées par Claude). Temps limité.
export async function imageDepuisPages(urls, { ms = 9000 } = {}) {
  const pages = [...new Set((urls || []).filter((u) => typeof u === "string" && u.startsWith("https://") && !SITES_EVITES.test(u)))].slice(0, 6);
  if (!pages.length) return null;
  const fin = Date.now() + ms;
  const resultats = await Promise.all(pages.map(async (p) => {
    const html = await lireTexte(p, Math.min(5000, fin - Date.now()), 400_000);
    return html ? imagesDeLaPage(html, p) : [];
  }));
  for (const candidats of resultats) {
    for (const im of candidats.slice(0, 2)) {
      if (Date.now() > fin) return null;
      if (await estUneImage(im, Math.min(4000, fin - Date.now()))) return im;
    }
  }
  return null;
}

const cacheId = (cle) => String(cle || "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "inconnu";

// Pour un scan qui vient d'être fait : on part des sources déjà trouvées (aucun crédit Claude en plus).
export async function imagePourScan(data) {
  const cle = data?.cle || cleVin(data?.vin);
  const c = await lireCache(`images/${cacheId(cle)}.json`).catch(() => null);
  if (c && c.image) return c.image;
  const image = await imageDepuisPages((data?.sources || []).map((s) => s.url)).catch(() => null);
  if (image) await ecrireCache(`images/${cacheId(cle)}.json`, { image, date: new Date().toISOString() }).catch(() => {});
  return image;
}

const SANS_IMAGE_JOURS = 14; // un vin sans photo trouvée n'est recherché à nouveau qu'au bout de 14 jours

// Pour une dégustation déjà jouée : cache, puis sources de l'historique, puis une petite recherche web.
export async function imagePourVin({ nom, producteur, millesime, appellation, cle }) {
  const k = cle || cleVin({ nom, producteur, millesime });
  const chemin = `images/${cacheId(k)}.json`;
  const c = await lireCache(chemin).catch(() => null);
  if (c && (c.image || Date.now() - Date.parse(c.date) < SANS_IMAGE_JOURS * 86400000)) return { image: c.image || null, cache: true };

  let pages = [];
  try {
    const idx = await readIndex();
    const p = idx.find((e) => e.cle === k);
    if (p) pages = ((await readPartie(p.id))?.sources || []).map((s) => s.url);
  } catch {}

  let image = await imageDepuisPages(pages).catch(() => null);
  if (!image && process.env.ANTHROPIC_API_KEY) {
    // Petite recherche web (2 recherches maximum) pour trouver des pages produit de cette bouteille.
    try {
      const client = new Anthropic();
      const vin = [producteur, nom, appellation, millesime].filter(Boolean).join(" ");
      const msg = await client.messages.create({
        model: "claude-opus-5-5",
        max_tokens: 2000,
        output_config: { effort: "low" },
        tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 2 }],
        messages: [{ role: "user", content: `Trouve des pages produit (site du domaine ou cavistes en ligne) qui vendent ou présentent ce vin, avec une photo de la bouteille : "${vin}". Fais une ou deux recherches puis réponds simplement "OK".` }],
      });
      const urls = [];
      for (const b of msg.content || []) {
        if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const r of b.content) if (r?.url) urls.push(r.url);
      }
      image = await imageDepuisPages(urls).catch(() => null);
    } catch (e) {
      console.error("Recherche de photo", e && e.message);
    }
  }
  await ecrireCache(chemin, { image: image || null, date: new Date().toISOString(), vin: [producteur, nom, millesime].filter(Boolean).join(" ") }).catch(() => {});
  return { image: image || null, cache: false };
}
