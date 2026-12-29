import type { LocalizedText } from '@cardcraft-castles/engine';
import type { IconName } from '../ui/assets';

/**
 * What changed in each update, written for players. The newest release goes
 * first; the main menu opens it once per player (`id` is what is remembered),
 * and the "What's new" button opens it again whenever they like.
 *
 * Card and hero pictures come from the catalog, so their texts and costs are
 * always the current ones; `note` says what changed on each.
 */
export interface ChangelogCard {
  /** A card id or, with `hero: true`, a hero id. */
  id: string;
  hero?: boolean;
  /** Short line under the card, e.g. "Cost 8 → 6". */
  note: LocalizedText;
}

export interface ChangelogSection {
  icon: IconName;
  title: LocalizedText;
  body?: LocalizedText;
  cards?: ChangelogCard[];
  /** Short bullet points (for smaller improvements). */
  points?: { icon: IconName; text: LocalizedText }[];
}

export interface ChangelogRelease {
  /** Stable id; changing it shows the dialog again to everyone. */
  id: string;
  date: LocalizedText;
  title: LocalizedText;
  lead: LocalizedText;
  sections: ChangelogSection[];
}

const cost = (from: number, to: number): LocalizedText => ({ es: `Coste ${from} → ${to}`, en: `Cost ${from} → ${to}` });

export const CHANGELOG: ChangelogRelease[] = [
  {
    id: '2026-12-26',
    date: { es: '29 de diciembre de 2026', en: 'December 29, 2026' },
    title: { es: 'Mis Mazos', en: 'My Decks' },
    lead: {
      es: 'Construye tus propios mazos desde el menú principal y llévalos a cualquier partida, también online.',
      en: 'Build your own decks from the main menu and take them into any game, online too.',
    },
    sections: [
      {
        icon: 'cards',
        title: { es: 'Tus mazos, siempre a mano', en: 'Your decks, always at hand' },
        points: [
          { icon: 'book', text: { es: 'Guarda <b>hasta 12 mazos</b>, cada uno con su nombre y su portada. Se arman con las cartas que has ganado en la Campaña.', en: 'Keep <b>up to 12 decks</b>, each with its name and cover. You build them with the cards you have won in the Campaign.' } },
          { icon: 'sword', text: { es: 'Al elegir héroe eliges también el mazo: <b>contra la IA</b>, entre <b>dos jugadores</b> y online en <b>Casual</b>.', en: 'When you choose your hero you also choose your deck: <b>against the AI</b>, for <b>two players</b> and online in <b>Casual</b>.' } },
          { icon: 'scroll', text: { es: '¿Aún no tienes mazo? El <b>mazo recomendado</b> te lo presta el juego.', en: 'No deck yet? The game lends you the <b>recommended deck</b>.' } },
          { icon: 'hero', text: { es: 'En <b>Clasificado</b> todos siguen con el mazo común.', en: 'In <b>Ranked</b> everyone still plays the common deck.' } },
          ],
        },
      ],
  },
  {
    id: '2026-12-26-campana',
    date: { es: '29 de diciembre de 2026', en: 'December 29, 2026' },
    title: { es: 'De tres cartas a un gran mazo', en: 'From three cards to a great deck' },
    lead: {
      es: 'Las campañas nuevas empiezan con muy poco y cada victoria se nota mucho más.',
      en: 'New campaigns start with very little, and every victory counts for much more.',
    },
    sections: [
      {
        icon: 'scroll',
        title: { es: 'Un mazo que crece contigo', en: 'A deck that grows with you' },
        points: [
          { icon: 'book', text: { es: 'Empiezas con <b>tres cartas distintas</b>, una de cada escuela, y un mazo de 12.', en: 'You start with <b>three different cards</b>, one from each school, and a deck of 12.' } },
          { icon: 'combo', text: { es: 'Tus primeras ocho victorias dan <b>más cartas nuevas</b>, además del premio de cada territorio.', en: 'Your first eight victories give <b>more new cards</b>, on top of each territory’s own reward.' } },
          { icon: 'sword', text: { es: 'Al reclamar el premio ves <b>todas las copias</b> que ganas de cada carta.', en: 'When you claim your reward you see <b>every copy</b> you win of each card.' } },
          { icon: 'hero', text: { es: 'Tu campaña empezada <b>sigue igual</b>, con todas sus cartas.', en: 'A campaign you already started <b>stays as it is</b>, with all its cards.' } },
        ],
      },
    ],
  },
  {
    id: '2026-12-01',
    date: { es: '1 de diciembre de 2026', en: 'December 1, 2026' },
    title: { es: 'Tu mazo, a tu manera', en: 'Your deck, your way' },
    lead: {
      es: 'En la Campaña ya no llevas todas tus cartas a la batalla: ahora eliges cuáles forman tu mazo.',
      en: 'In the Campaign you no longer take every card into battle: now you choose which ones make your deck.',
    },
    sections: [
      {
        icon: 'scroll',
        title: { es: 'El editor de mazos', en: 'The deck builder' },
        body: {
          es: 'Se abre al ganar tus primeras cartas de recompensa, con el botón Mazo del mapa. Mary te lo enseña la primera vez.',
          en: 'It opens once you win your first reward cards, from the Deck button on the map. Mary shows you around the first time.',
        },
        points: [
          { icon: 'book', text: { es: 'Un mazo lleva <b>de 40 a 60 cartas</b> y hasta <b>5 copias</b> de la misma.', en: 'A deck holds <b>40 to 60 cards</b> and up to <b>5 copies</b> of the same one.' } },
          { icon: 'combo', text: { es: '<b>Completar</b> rellena los huecos y <b>Recomendado</b> te arma un mazo entero si no quieres pensarlo.', en: '<b>Fill</b> tops the deck up and <b>Recommended</b> builds a whole deck if you would rather not think about it.' } },
          { icon: 'sword', text: { es: 'Los rivales de la Campaña siguen las mismas reglas: su mazo tiene tantas cartas como el tuyo.', en: 'Campaign rivals follow the same rules: their deck has as many cards as yours.' } },
        ],
      },
    ],
  },
  {
    id: '2026-11-27',
    date: { es: '27 de noviembre de 2026', en: 'November 27, 2026' },
    title: { es: 'Cartas Divinas', en: 'Divine cards' },
    lead: {
      es: 'Una rareza nueva, por encima de la Legendaria. Toma La Corona en la Campaña y el héroe que te llevó hasta allí te da su carta Divina.',
      en: 'A new rarity, above Legendary. Take the Crown in the Campaign and the hero who got you there gives you their Divine card.',
    },
    sections: [
      {
        icon: 'hero',
        title: { es: 'Una por héroe', en: 'One per hero' },
        body: {
          es: 'Son seis, una por héroe. Ganas la del héroe con el que vences la batalla final. Para conseguirlas todas, vuelve a tomar La Corona con otro héroe.',
          en: 'There are six, one per hero. You win the one of the hero you beat the final battle with. To collect them all, take the Crown again with another hero.',
        },
        cards: [
          { id: 'plano-de-la-corona', note: { es: 'La Arquitecta', en: 'The Architect' } },
          { id: 'juramento-inquebrantable', note: { es: 'El Guardián', en: 'The Warden' } },
          { id: 'piedra-filosofal', note: { es: 'El Alquimista', en: 'The Alchemist' } },
          { id: 'invierno-eterno', note: { es: 'La Hechicera', en: 'The Sorceress' } },
          { id: 'carga-de-la-corona', note: { es: 'El Mariscal', en: 'The Marshal' } },
          { id: 'la-gran-mecha', note: { es: 'La Saboteadora', en: 'The Saboteur' } },
        ],
      },
      {
        icon: 'keep',
        title: { es: 'Solo en tu mazo', en: 'Only in your deck' },
        points: [
          { icon: 'sword', text: { es: 'Tus cartas Divinas entran en tu mazo en cada partida: contra la IA, en línea y en la Campaña. Nadie más las tiene.', en: 'Your Divine cards join your deck in every game: against the AI, online and in the Campaign. Nobody else has them.' } },
          { icon: 'clock', text: { es: 'Se barajan al azar con el resto del mazo, como cualquier otra carta.', en: 'They are shuffled at random with the rest of the deck, like any other card.' } },
          { icon: 'scroll', text: { es: 'Si ya tomaste La Corona, la carta de ese héroe ya es tuya.', en: 'If you already took the Crown, that hero’s card is already yours.' } },
        ],
      },
    ],
  },
  {
    id: '2026-11-21',
    date: { es: '21 de noviembre de 2026', en: 'November 21, 2026' },
    title: { es: 'Héroes en equilibrio', en: 'Heroes in balance' },
    lead: {
      es: 'Ajustamos cuatro héroes para que todos tengan las mismas opciones de ganar, tanto en duelo como en Todos contra todos.',
      en: 'We tuned four heroes so that every one of them has the same chance to win, in duels and in Free-for-all.',
    },
    sections: [
      {
        icon: 'hero',
        title: { es: 'En duelo', en: 'In duels' },
        body: {
          es: 'La Hechicera dominaba en las partidas más reñidas, y la Arquitecta y el Mariscal se quedaban un poco atrás.',
          en: 'The Sorceress dominated the closest games, while the Architect and the Marshal fell a little behind.',
        },
        cards: [
          { id: 'hechicera', hero: true, note: { es: 'Quemadura de su definitiva: 1 turno menos', en: 'Ultimate Burn: 1 turn shorter' } },
          { id: 'mariscal', hero: true, note: { es: 'Definitiva: 13 → 14 de daño', en: 'Ultimate: 13 → 14 damage' } },
          { id: 'arquitecta', hero: true, note: { es: 'Definitiva: +8 → +9 Castillo', en: 'Ultimate: +8 → +9 Castle' } },
        ],
      },
      {
        icon: 'users',
        title: { es: 'En Todos contra todos', en: 'In Free-for-all' },
        body: {
          es: 'Con tres castillos algunos héroes tienen ahora sus propios números.',
          en: 'With three castles, some heroes now have numbers of their own.',
        },
        points: [
          {
            icon: 'hero',
            text: {
              es: '<b>Saboteadora:</b> al descartar o hacer descartar, roba 3 recursos a cada rival, no solo a uno.',
              en: '<b>Saboteur:</b> when you discard or make a rival discard, steal 3 resources from every rival, not just one.',
            },
          },
          {
            icon: 'sword',
            text: {
              es: '<b>Mariscal:</b> su definitiva hace 10 de daño a cada rival (antes 8).',
              en: '<b>Marshal:</b> his ultimate deals 10 damage to each rival (was 8).',
            },
          },
          {
            icon: 'keep',
            text: {
              es: '<b>Arquitecta:</b> su definitiva da +8 Castillo y +10 Muralla, sin el Cantero extra.',
              en: '<b>Architect:</b> her ultimate gives +8 Castle and +10 Wall, without the extra Mason.',
            },
          },
          {
            icon: 'mana',
            text: {
              es: '<b>Alquimista:</b> gana +2 de un recurso al azar cada turno (antes +3).',
              en: '<b>Alchemist:</b> gains +2 of a random resource each turn (was +3).',
            },
          },
          {
            icon: 'burn',
            text: {
              es: '<b>Hechicera:</b> la Quemadura de su definitiva sigue como antes.',
              en: '<b>Sorceress:</b> her ultimate’s Burn stays as it was.',
            },
          },
        ],
      },
    ],
  },
  {
    id: '2026-11-20',
    date: { es: '20 de noviembre de 2026', en: 'November 20, 2026' },
    title: { es: 'Gremios, observadores y más', en: 'Guilds, spectators and more' },
    lead: {
      es: 'Las cartas de trabajadores por fin merecen la pena, dos héroes se ponen al día y ahora puedes mirar partidas ajenas.',
      en: 'Worker cards are finally worth it, two heroes catch up and you can now watch other people’s games.',
    },
    sections: [
      {
        icon: 'worker',
        title: { es: 'Cartas de trabajadores: invierte sin perder el turno', en: 'Worker cards: invest without losing your turn' },
        body: {
          es: 'Antes, contratar un trabajador te costaba todo el turno y tardaba muchas rondas en compensar. Ahora estas cartas son más baratas y, además, <b>te dejan jugar otra carta en el mismo turno</b>. Consigue tu trabajador y ataca o construye a la vez.',
          en: 'Hiring a worker used to cost your whole turn and took many rounds to pay off. Now these cards are cheaper and <b>let you play another card in the same turn</b>. Get your worker and still attack or build.',
        },
        cards: [
          { id: 'gremio-de-canteros', note: cost(8, 6) },
          { id: 'leva-de-herreros', note: cost(8, 6) },
          { id: 'circulo-de-estudio', note: cost(8, 6) },
          { id: 'fragua-del-gremio', note: cost(8, 6) },
          { id: 'aula-de-arcanistas', note: cost(8, 6) },
          { id: 'maestro-de-obras', note: cost(10, 9) },
          { id: 'gremios-unidos', note: cost(12, 10) },
        ],
      },
      {
        icon: 'hero',
        title: { es: 'Héroes más igualados', en: 'Better balanced heroes' },
        body: {
          es: 'La Arquitecta se había quedado atrás y el Mariscal lo notaba frente a rivales con más recursos. Ahora los seis héroes ganan casi lo mismo.',
          en: 'The Architect had fallen behind, and the Marshal struggled against richer opponents. Now all six heroes win about equally often.',
        },
        cards: [
          { id: 'arquitecta', hero: true, note: { es: 'Su definitiva da también +1 Cantero', en: 'Her ultimate also gives +1 Mason' } },
          { id: 'mariscal', hero: true, note: { es: 'Definitiva: 10 → 13 de daño', en: 'Ultimate: 10 → 13 damage' } },
        ],
      },
      {
        icon: 'eye',
        title: { es: 'Nuevo: modo observador', en: 'New: spectator mode' },
        body: {
          es: '¿La sala está llena? Pulsa <b>Observar</b> en la lista de salas, o abre el enlace de invitación, y mira la partida en directo sin ver las cartas de nadie. En <b>Todos contra todos</b>, si tu castillo cae, sigues viendo el final.',
          en: 'Room full? Tap <b>Watch</b> in the room list, or open the invite link, and follow the game live without seeing anyone’s cards. In <b>Free-for-all</b>, if your castle falls you keep watching until the end.',
        },
      },
      {
        icon: 'enchant',
        title: { es: 'Mejoras', en: 'Improvements' },
        points: [
          {
            icon: 'sword',
            text: {
              es: 'Las cartas de ataque muestran cada bonificación de daño por separado: la del héroe, la de tus encantamientos y la de la Furia del Ocaso.',
              en: 'Attack cards show each damage bonus separately: your hero’s, your enchantments’ and the Twilight Fury’s.',
            },
          },
          {
            icon: 'burn',
            text: {
              es: 'En el dado del Barril de Pólvora, el 1 es ahora una calavera roja: se ve venir el desastre.',
              en: 'On the Powder Keg die, the 1 is now a red skull, so you can see disaster coming.',
            },
          },
          {
            icon: 'scroll',
            text: {
              es: 'La pantalla de victoria y derrota cabe entera, sin desplazarse, en cualquier pantalla.',
              en: 'The victory and defeat screen now fits on any screen without scrolling.',
            },
          },
          {
            icon: 'sunset',
            text: {
              es: 'Los eventos de batalla y la Furia del Ocaso se anuncian más limpios, sin caja alrededor de la carta.',
              en: 'Battle events and the Twilight Fury are announced more cleanly, without a box around the card.',
            },
          },
          {
            icon: 'menu',
            text: {
              es: 'Móvil en horizontal: el mazo y las cartas jugadas pasan a la barra de arriba, y los textos de las cartas se leen mejor.',
              en: 'Phones in landscape: the deck and played cards move to the top bar, and card texts are easier to read.',
            },
          },
        ],
      },
    ],
  },
];

const SEEN_KEY = 'cardcraft-castles:changelog-seen';

/** The newest release, if this player has not seen it yet. */
export function unseenRelease(): ChangelogRelease | null {
  const latest = CHANGELOG[0];
  if (!latest) return null;
  try {
    return localStorage.getItem(SEEN_KEY) === latest.id ? null : latest;
  } catch {
    // Without storage, never pop it up uninvited (it would come back on every visit).
    return null;
  }
}

export function markChangelogSeen(): void {
  const latest = CHANGELOG[0];
  if (!latest) return;
  try {
    localStorage.setItem(SEEN_KEY, latest.id);
  } catch {
    // Private mode or blocked storage: nothing to remember.
  }
}
