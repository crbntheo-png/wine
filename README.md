# À l'aveugle

Jeu de dégustation de vin à l'aveugle : une personne photographie l'étiquette, Claude prépare un quiz (région, cépage, âge, arômes...), tout le monde goûte et devine.

- `index.html` : l'appli (une seule page, pas de build)
- `api/quiz.js` : fonction Vercel qui envoie la photo à Claude et renvoie le quiz
- Variable à régler sur Vercel : `ANTHROPIC_API_KEY`
