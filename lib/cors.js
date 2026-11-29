// Sites autorisés à utiliser le moteur depuis un navigateur : l'appli elle-même et la Garderie.
const AUTORISES = new Set([
  "https://a-l-aveugle-five.vercel.app",
  "https://qg-du-week-end.vercel.app",
]);

// Renvoie true si la requête est une simple vérification (OPTIONS) déjà traitée.
export function cors(req, res) {
  const origin = req.headers?.origin;
  if (origin && (AUTORISES.has(origin) || /^http:\/\/localhost:\d+$/.test(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}
