import type { LocalizedText } from '@cardcraft-castles/engine';
import { L, fill } from '../app/i18n';

/** Texts that only the VR version uses. Everything else comes from `app/i18n.ts` and the catalog. */
const VR_TEXT = {
  enter: { es: 'Entrar en VR', en: 'Enter VR' },
  preview: { es: 'Ver en esta pantalla', en: 'View on this screen' },
  flat: { es: 'Jugar en pantalla plana', en: 'Play on a flat screen' },
  lead: { es: 'Entra en el valle: los castillos se levantan delante de ti.', en: 'Step into the valley: the castles rise in front of you.' },
  noHeadset: {
    es: 'Este navegador no tiene un visor de realidad virtual. Abre esta misma dirección en el navegador de tu Meta Quest, o mira la escena aquí con el ratón.',
    en: 'This browser has no virtual reality headset. Open this same address in your Meta Quest browser, or look at the scene here with the mouse.',
  },
  failed: { es: 'No se pudo entrar en VR: {why}', en: 'Could not enter VR: {why}' },
  loadFailed: { es: 'No se pudo cargar el valle. Recarga la página.', en: 'The valley could not be loaded. Reload the page.' },
  castle: { es: 'Castillo', en: 'Castle' },
  help: {
    es: 'Apunta a una carta y mantén el gatillo para agarrarla. Suéltala hacia los castillos para jugarla.',
    en: 'Point at a card and hold the trigger to grab it. Let go of it towards the castles to play it.',
  },
  loading: { es: 'Preparando el valle… {n} %', en: 'Preparing the valley… {n}%' },
  goal: { es: 'Sube tu Castillo a {n}, o derriba el del rival', en: 'Raise your Castle to {n}, or bring down theirs' },
  guideGrab: { es: 'Apunta a una carta y mantén el gatillo para agarrarla', en: 'Point at a card and hold the trigger to grab it' },
  guideRead: { es: 'Con un toque corto la ves en grande', en: 'A short press shows it large' },
  holdOut: { es: 'Llévala hacia los castillos', en: 'Take it towards the castles' },
  letGoPlay: { es: 'Suelta para jugarla', en: 'Let go to play it' },
  letGoDiscard: { es: 'Suelta para descartarla', en: 'Let go to discard it' },
  shield: { es: 'Escudo', en: 'Shield' },
  burn: { es: 'Quemadura', en: 'Burn' },
  frost: { es: 'Escarcha', en: 'Frost' },
  rust: { es: 'Óxido', en: 'Rust' },
  zoom: { es: 'Palanca arriba o abajo: cambia el tamaño del valle', en: 'Stick up or down: change the size of the valley' },
  discardHere: { es: 'Suelta aquí para descartar', en: 'Drop here to discard' },
  thinking: { es: 'El rival piensa…', en: 'The rival is thinking…' },
  yourMove: { es: 'Tu turno: juega o descarta una carta', en: 'Your turn: play or discard a card' },
  leave: { es: 'Salir', en: 'Leave' },
  stay: { es: 'Seguir', en: 'Stay' },
  leaveConfirm: { es: '¿Salir al menú? La partida queda guardada.', en: 'Leave to the menu? The game is saved.' },
  exitVr: { es: 'Salir de VR', en: 'Exit VR' },
  end: { es: 'Terminar turno', en: 'End turn' },
  done: { es: 'No descartar más', en: 'Stop discarding' },
  blocked: { es: 'Bloqueado', en: 'Blocked' },
  noCastle: { es: 'No se pudo cargar un castillo', en: 'A castle could not be loaded' },
} as const satisfies Record<string, LocalizedText>;

export function vt(key: keyof typeof VR_TEXT, values: Record<string, string | number> = {}): string {
  return fill(L(VR_TEXT[key]), values);
}
