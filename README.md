# CinéSync

> **Développement en pause.** Le site reste accessible dans sa version actuelle. Aucune reprise n’est prévue pour le moment.

CinéSync est un salon vidéo privé à deux, sans compte ni serveur applicatif.

[Ouvrir CinéSync](https://slidou.github.io/cinesync/)

- Lecture synchronisée de fichiers locaux ou de liens vidéo directs.
- Envoi de fichiers en pair-à-pair, chat et microphone.
- Partage d’onglet ou d’écran, avec réglages de qualité et diagnostics.
- Profil, avatars et ambiance du salon personnalisables.

## Utilisation

Créez un salon, partagez son lien privé avec votre partenaire et ouvrez tous les deux la même source vidéo. Le créateur doit être présent lors de la première admission. Pour le direct, sélectionnez explicitement l’onglet ou l’écran à capturer et autorisez le son si disponible. Partagez uniquement des contenus que vous êtes autorisé à transmettre.

L’identité, les accès et les thèmes restent enregistrés dans le navigateur. Sauvegardez votre identité chiffrée depuis **Identité et accès** ; l’export des thèmes est indépendant.

## Installation

Site statique : hébergez les fichiers à la racine d’un site HTTPS ou sous un répertoire GitHub Pages. Aucun build n’est nécessaire. En local : `python -m http.server 8000`, puis ouvrez `http://localhost:8000`.

Chrome et Edge sont les navigateurs de référence. Les formats lisibles dépendent du navigateur. Les fichiers sont transmis sans réencodage ; le direct est encodé par WebRTC et sa qualité dépend du réseau. Les relais Nostr et STUN publics servent à la mise en relation ; sans TURN, certaines connexions peuvent échouer. Le site ne contourne pas les protections de capture des contenus.

[Architecture](ARCHITECTURE.md) · [Changelog](CHANGELOG.md) · [Licences tierces](THIRD-PARTY-NOTICES.md)
