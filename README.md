# À l'aveugle

Jeu de dégustation de vin : on photographie l'étiquette, Claude se renseigne sur Internet et prépare un quiz de dégustation (robe, nez, sec/fruité, tanins, acidité, finale, évolution). Chacun note aussi le vin en %.

- Appli : https://a-l-aveugle-five.vercel.app
- `index.html` : l'appli (une seule page, sans build)
- `lib/generate.js` : le moteur (Claude + recherche web)
- `lib/store.js` : l'historique (Vercel Blob privé)

## Le moteur, utilisable par d'autres applis (la Garderie)

Autorisé depuis `https://qg-du-week-end.vercel.app` (CORS).

### Scanner un vin (tâche de fond : continue même si l'appli est fermée)
- `POST /api/scan` avec `{ "image": "<jpeg en base64 ou data URL>" }` ou `{ "nom": "Château Musar 2017" }`
  → `202 { "job": "<uuid>", "statut": "en_cours" }`
- `GET /api/scan?job=<uuid>` → `{ "statut": "en_cours" }`, puis `{ "statut": "pret", "resultat": QUIZ }` ou `{ "statut": "erreur", "erreur": "..." }`
  - Le résultat est gardé côté serveur : n'importe quel téléphone peut venir le chercher avec le numéro.
  - Un scan "en cours" depuis plus de 3 minutes est renvoyé comme erreur ("interrompu, relance-le").
- `QUIZ` = `{ vin: {nom, producteur, pays, region, appellation, cepages, millesime, couleur, degre, elevage, aromes}, questions: [{categorie, question, options[4], reponse (index), explication, fiabilite: "sure"|"probable", points 1-3}], sources: [{url, titre}], cle, deja: [parties déjà jouées avec ce vin] }`

### Photo propre de la bouteille
- Dans le résultat d'un scan : `QUIZ.vin.image` = adresse https d'une photo produit (page de caviste ou du domaine), ou `null`.
- Pour un vin déjà joué : `POST /api/image {nom, producteur?, millesime?, appellation?, cle?}` (ou `GET` avec les mêmes paramètres) → `{ image: "https://..." | null, cache }`.
- La photo vient de l'image annoncée par la page produit (JSON-LD Product ou og:image), vérifiée comme vraie image. Jamais inventée par Claude.
- Cache par vin : une même bouteille ne coûte qu'une fois (si rien n'est trouvé, nouvel essai au bout de 14 jours).

### Historique commun
- `GET /api/historique` → liste résumée (la plus récente d'abord) ; `GET /api/historique?id=<id>` → une partie complète.
- `POST /api/historique` avec une partie terminée :
  `{ ref, origine: "garderie"|"appli", vin, questions: [... + choix: {joueur: index}], joueurs: [...], scores: {joueur: points}, total, mode, sources, photo?, miniature? }`
  - `ref` (6-80 caractères a-z 0-9 -) : identifiant unique de la partie ; envoyée deux fois, elle n'est enregistrée qu'une fois.
- `POST /api/historique` avec `{ id, notes: {joueur: 0-100} }` → enregistre les notes en %.
- La liste se répare toute seule si une partie manque.

## Tests en local
`STOCKAGE_LOCAL=<dossier>` remplace Vercel Blob par des fichiers. Variables sur Vercel : `ANTHROPIC_API_KEY`, `BLOB_READ_WRITE_TOKEN`.
