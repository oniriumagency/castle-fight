# Cardcraft: Castles

## Publicar

- Producción: cada push a `main` publica games.onirium.agency (el juego en `/cardcraft-castles/`) con [Deploy](.github/workflows/deploy.yml).
- La beta (`https://cardcraft-castles-preview.oniriumagency.workers.dev`, Worker `cardcraft-castles-preview`) se publica con [Preview](.github/workflows/preview.yml).
- **Regla: todo lo que se publica va también a la beta.** Preview corre en cada push a `main`, así la beta siempre está al día con producción. No quites `main` de sus ramas. Si algún día falla o no corre, lánzalo a mano sobre `main` después de publicar.
- Para probar algo solo en la beta, súbelo a una rama `preview/<nombre>`: queda ahí hasta el siguiente push a `main`.
- La beta ya no tiene enlace desde games.onirium.agency, pero hay gente con la dirección.

## Assets fuera del repo

- Todo asset de trabajo (ilustraciones, sprites, vídeos fuente, sonidos, GIFs de prueba, prompts) se guarda también, ordenado, en la carpeta del proyecto en el PC de Magne: `D:\Cardcraft Castles`.
- Carpetas: `Cardcraft Cards`, `Castillos`, `Flags`, `Music`, `Sounds` (p. ej. `Sounds\pasos-cantero`), `itch`, `Animaciones` (`Cartas` con los GIFs por carta; `Motin` con `video`, `sprites`, `gifs`, `herramientas`). Si algo nuevo no encaja, crea una subcarpeta con nombre claro.
- Al repo solo va la versión que usa el juego (p. ej. `apps/client/public/sprites`, `public/sfx`).
