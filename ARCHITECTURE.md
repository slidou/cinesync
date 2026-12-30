# Architecture

CinéSync est un frontend statique ES modules. Les deux participants consentants échangent via WebRTC ; la signalisation Nostr utilise des relais publics et les connexions directes utilisent STUN. Aucun serveur applicatif ni TURN n'est déployé.

| Fichier | Responsabilité |
| --- | --- |
| `index.html` | Interface, orchestration, lecteur, commandes, chat et transfert |
| `room-security.mjs` | Liens secrets, admission cryptographique, historique signé, sauvegarde chiffrée |
| `room-vault.mjs` | Coffre IndexedDB et verrouillage des accès concurrents |
| `trystero-nostr.mjs` | Trystero 0.26.0, adaptation locale liant les preuves à la connexion DTLS |
| `screen-share.mjs` | Cycle de vie du partage et arbitrage des diffuseurs |
| `session-recovery.mjs` | Surveillance ICE et confirmation de la reprise |
| `video-quality.mjs` | Réglages d'encodage, statistiques et diagnostics |
| `customization.mjs` | Validation, stockage et synchronisation authentifiée de la personnalisation |
| `customization-ui.mjs`, `customization.css` | Interface de personnalisation |

Les clés privées, accès et thèmes restent dans le navigateur. Les messages ne sont pas conservés. Une admission authentifiée précède l'échange de médias et de données ; un lien connu ne suffit pas pour remplacer une identité admise. Conserver l'origine du site et le schéma du coffre lors des mises à jour. Les liens privés et exports d'identité ne doivent pas être publiés. Les relais et les pairs peuvent observer les métadonnées réseau nécessaires aux connexions.

Les réglages demandés ne garantissent pas la résolution et le débit effectivement obtenus. Le RTT ICE n'est pas la latence de bout en bout. La capture nécessite une action volontaire et une autorisation du navigateur.

Références : [Trystero 0.26.0](https://github.com/dmotz/trystero/tree/0.26.0), [API Screen Capture](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Capture_API), [WebRTC](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API).
