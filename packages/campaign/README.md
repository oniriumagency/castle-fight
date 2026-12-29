# @cardcraft-castles/campaign

El modo Campaña. Todo lo que no es pantalla vive aquí: el mapa, el progreso, los mazos rivales, la dificultad y los textos de la historia. No depende del navegador.

- `src/data.ts`: los 6 reinos, sus 5 territorios (4 feudos y el castillo), la Corona final, los capitanes, los terrenos, las cartas iniciales y las recompensas de cada territorio. Las fronteras son las únicas rutas de ataque.
- `src/progress.ts`: la partida guardada (`CampaignSave`), qué se puede atacar, la colección y el mazo del jugador, el mazo y la dificultad de cada rival, y cómo se arma (`battleSetup`) y se cierra (`settleBattle`) cada batalla. Al perder, el territorio secuestra una copia al azar, que se recupera al conquistarlo.
- `src/dialogues.ts`: prólogo, presentaciones de cada reino, castillos, caídas, despertar de la definitiva, batalla final y epílogo, en español e inglés.

Reglas que solo valen dentro de la campaña: se empieza con la Arquitecta y 3 cartas, una de cada escuela (`FIRST_CARDS`); las otras 15 básicas llegan de dos en dos con las primeras victorias (`EARLY_CARDS`), además del premio de cada territorio; los capitanes no tienen pasiva ni definitiva; la definitiva del jugador despierta al tomar el primer castillo; las partidas no cuentan para el récord.

El mazo: al principio son todas las cartas que se tienen (12, luego unas 28). En cuanto hay 40, tras la segunda victoria, el jugador arma su mazo con las reglas del motor (`DECK_RULES`: de 40 a 60 cartas, hasta 5 copias). `playerDeck` devuelve el guardado, ajustado a lo que aún tiene, o el recomendado (`defaultDeck`, 54 cartas como mucho). El rival lleva un mazo del mismo tamaño: hasta un tercio son cartas de su reino, las más fuertes primero, y el resto es el mazo del jugador sin sus peores cartas (`rivalDeck`). Los cuatro primeros capitanes juegan más flojo y con menos cartas de su reino.

Las campañas empezadas antes de este cambio (sin `fewCards`) siguen como estaban: ya tienen las 18 básicas.

```sh
pnpm --filter @cardcraft-castles/campaign test
pnpm --filter @cardcraft-castles/campaign sim -- --games 40 --difficulty normal
```
