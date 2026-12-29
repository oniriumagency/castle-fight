/**
 * Cardcraft: Castles in virtual reality (`/vr/`), for the Meta Quest browser.
 *
 * A page of its own, so the flat game does not load any of it. It shares the
 * rules, the AI, the paintings, the sounds and the settings with the flat
 * game, and draws them around the player with three.js and WebXR.
 */
import '@fontsource/cinzel/700.css';
import '@fontsource/cinzel/800.css';
import '@fontsource/eb-garamond/500.css';
import '@fontsource/eb-garamond/700.css';
import './vr.css';
import * as THREE from 'three';
import { initErrorReporting, reportProblem } from '../app/errorReport';
import { initOffline } from '../app/offline';
import { settings } from '../app/settings';
import { audio } from '../fx/audio';
import { loadedImages } from './art';
import { Effects } from './effects';
import { VrGame } from './game';
import { loadEmblems, loadFonts } from './panels';
import { Pointers } from './pointers';
import { vt } from './text';
import { GROUND_Y, buildWorld, type World } from './world';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const page = $('vr-page');
const enterBtn = $<HTMLButtonElement>('vr-enter');
const previewBtn = $<HTMLButtonElement>('vr-preview');
const note = $('vr-note');

/** Eye height on a normal screen, and the starting guess in the headset. */
const EYE = 1.5;
/** `?plano` in the address keeps the flat version in the headset (see `vr/plugin.ts`). */
const FLAT_PARAM = 'plano';
const ZOOM = { min: 0.35, max: 1.5 };

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(1);
$('vr-stage').append(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 200);
/** Holds the camera and the controllers: turning it puts the castles in front of the player. */
const rig = new THREE.Group();
rig.add(camera);
/** A dark veil before the eyes: the valley fades in once it is ready and the player is in place. */
const veil = new THREE.Mesh(
  new THREE.SphereGeometry(0.4, 12, 8),
  new THREE.MeshBasicMaterial({ color: 0x0d1020, side: THREE.BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false }),
);
veil.renderOrder = 100;
veil.frustumCulled = false;
veil.visible = false;
camera.add(veil);
const table = new THREE.Group();
table.position.y = EYE;
scene.add(rig, table);
const pointers = new Pointers(renderer, rig, scene);

let world: World | null = null;
let effects: Effects | null = null;
let game: VrGame | null = null;
let previewing = false;
/** Frames left before placing the player, while the headset finds its position. */
let settle = 0;
/** For how long the head has been away from the height of the table. */
let adrift = 0;
let zoom = 1;

function resize(): void {
  if (renderer.xr.isPresenting) return;
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  // A narrow window still shows both castles.
  camera.fov = Math.min(95, Math.max(62, (2 * Math.atan(Math.tan((85 * Math.PI) / 360) / camera.aspect) * 180) / Math.PI));
  camera.updateProjectionMatrix();
}

/** Turns and moves the rig so that the player, wherever they stand, looks at the castles. */
function centre(): void {
  const { position, quaternion } = camera;
  const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
  const yaw = Math.atan2(-ahead.x, -ahead.z);
  rig.rotation.y = -yaw;
  const offset = new THREE.Vector3(position.x, 0, position.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
  rig.position.set(-offset.x, 0, -offset.z);
  // Sitting on the floor or a headset with no floor level: the table stays within reach.
  if (position.y < 0.6) rig.position.y = 1.1 - position.y;
  table.position.y = position.y + rig.position.y;
  adrift = 0;
}

let last = performance.now();
let time = 0;
const head = new THREE.Vector3();
let failed = false;

function frame(): void {
  const now = performance.now();
  // A pause (the headset taken off) is not played back in one jump.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  time += dt;
  const presenting = renderer.xr.isPresenting;
  try {
    if (presenting && settle > 0 && camera.position.lengthSq() > 0 && --settle === 0) centre();
    rig.updateMatrixWorld(true);
    camera.getWorldPosition(head);
    if (presenting) followHeight(dt);
    const lift = veil.material.opacity + (settle > 0 ? 1 : -dt / 0.9);
    veil.material.opacity = Math.min(1, Math.max(0, lift));
    veil.visible = presenting && veil.material.opacity > 0;
    pointers.update(presenting);
    const stick = presenting ? pointers.stick() : 0;
    if (stick && world) setZoom(zoom * Math.exp(stick * dt * 0.9));
    world?.update(time);
    game?.update(dt, time, head);
    const layer = renderer.xr.getSession()?.renderState.baseLayer;
    effects?.update(dt, presenting ? (layer?.framebufferHeight ?? 1700) : renderer.domElement.height);
  } catch (error) {
    // One bad frame must not leave the player in the dark: keep drawing, report it once.
    if (!failed) reportProblem('vr-frame', error);
    failed = true;
  }
  renderer.render(scene, camera);
}

/** Sitting down or standing up: after a moment the table glides to the new height. Leaning does not move it. */
function followHeight(dt: number): void {
  const gap = head.y - table.position.y;
  adrift = Math.abs(gap) > 0.2 ? adrift + dt : Math.abs(gap) < 0.02 ? 0 : adrift && adrift > 1.2 ? adrift : 0;
  if (adrift > 1.2) table.position.y += gap * (1 - Math.exp(-dt * 3));
}

/** The valley from a scale model on a table to its full size. */
function setZoom(value: number): void {
  zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, value));
  world!.field.scale.setScalar(zoom);
  world!.field.position.y = GROUND_Y * Math.min(1, 0.45 + zoom * 0.55);
}

function setNote(text: string): void {
  note.textContent = text;
  note.hidden = !text;
}

const loading = (async () => {
  await Promise.all([loadFonts(), loadEmblems()]);
  world = await buildWorld(scene);
  effects = new Effects(world.field);
  game = new VrGame({
    field: world.field,
    table,
    pointers,
    effects,
    onExit: () => {
      const session = renderer.xr.getSession();
      if (session) void session.end();
      else leavePreview();
    },
  });
  pointers.onRelease = (pointer) => game!.drop(pointer);
  await game.prepare();
  // Everything goes to the graphics card now, not in the first seconds inside the headset.
  await renderer.compileAsync(scene, camera).catch(() => undefined);
  scene.traverse((o) => {
    const map = o instanceof THREE.Mesh ? ((o.material as THREE.MeshBasicMaterial).map ?? null) : null;
    if (map) renderer.initTexture(map);
  });
  // Local tooling (screenshots, tests in an emulated headset) drives the scene from here.
  if (import.meta.env.DEV) Object.assign(window, { __vr: { scene, camera, rig, table, renderer, game, world, effects, pointers, setZoom } });
})();

let started = false;
async function startGame(): Promise<void> {
  await loading;
  if (started) return;
  started = true;
  void game!.open();
}

let entering = false;
async function enterVr(quiet = false): Promise<void> {
  if (entering || renderer.xr.isPresenting) return;
  entering = true;
  try {
    // Asked for inside the press itself: the headset refuses it otherwise.
    const session = await navigator.xr!.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] });
    session.addEventListener('end', () => {
      page.hidden = previewing;
      rig.position.set(0, 0, 0);
      rig.rotation.y = 0;
      table.position.y = EYE;
      camera.position.set(0, EYE, 0);
      camera.rotation.set(0, 0, 0);
      resize();
    });
    settle = 12;
    veil.material.opacity = 1;
    // Steady rather than high: the Quest 2 may otherwise ask for 90 images a second.
    if (session.supportedFrameRates?.includes(72)) void session.updateTargetFrameRate?.(72)?.catch(() => undefined);
    await renderer.xr.setSession(session);
    page.hidden = true;
    renderer.xr.getReferenceSpace()?.addEventListener('reset', () => (settle = 2));
    setNote('');
    await startGame();
  } catch (error) {
    if (!quiet) {
      reportProblem('vr-enter', error);
      setNote(vt('failed', { why: error instanceof Error ? error.message : String(error) }));
    }
  } finally {
    entering = false;
  }
}

/** The same scene on a normal screen: the mouse looks around and points. */
function enterPreview(): void {
  previewing = true;
  page.hidden = true;
  void startGame().catch(() => leavePreview());
}

function leavePreview(): void {
  previewing = false;
  page.hidden = false;
}

function mouseControls(): void {
  const canvas = renderer.domElement;
  let turning = false;
  const point = (e: PointerEvent): void => {
    pointers.aimMouse(new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2), camera);
  };
  camera.rotation.order = 'YXZ';
  canvas.addEventListener('pointerdown', (e) => {
    if (!previewing) return;
    point(e);
    pointers.update(false);
    canvas.setPointerCapture(e.pointerId);
    turning = !pointers.pressMouse();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!previewing) return;
    point(e);
    if (!turning) return;
    camera.rotation.y += e.movementX * 0.003;
    camera.rotation.x = Math.min(1, Math.max(-1, camera.rotation.x + e.movementY * 0.003));
  });
  canvas.addEventListener('pointerup', () => {
    turning = false;
    pointers.releaseMouse();
  });
  canvas.addEventListener('pointercancel', () => {
    turning = false;
    pointers.releaseMouse();
  });
  canvas.addEventListener('wheel', (e) => previewing && world && setZoom(zoom * Math.exp(-e.deltaY * 0.0008)), { passive: true });
}

async function vrSupported(): Promise<boolean> {
  try {
    return (await navigator.xr?.isSessionSupported('immersive-vr')) ?? false;
  } catch {
    return false;
  }
}

/** Both buttons wait for the valley, with how much of it has arrived. */
async function waitForValley(): Promise<void> {
  const buttons = [enterBtn, previewBtn];
  const labels = buttons.map((b) => b.textContent);
  let shown = 0;
  const show = (): void => {
    const { done, total } = loadedImages();
    // The total grows as the castles' lists arrive: the number only goes up.
    shown = Math.max(shown, total ? Math.min(99, Math.round((done / Math.max(total, 60)) * 100)) : 0);
    for (const b of buttons) {
      b.disabled = true;
      b.textContent = vt('loading', { n: shown });
    }
  };
  show();
  const timer = setInterval(show, 150);
  await loading.catch(() => undefined);
  clearInterval(timer);
  buttons.forEach((b, i) => {
    b.disabled = !game;
    b.textContent = labels[i]!;
  });
}

async function boot(): Promise<void> {
  initErrorReporting();
  initOffline();
  document.documentElement.lang = settings.get().locale;
  enterBtn.textContent = vt('enter');
  previewBtn.textContent = vt('preview');
  $('vr-lead').textContent = vt('lead');
  $('vr-help').textContent = `${vt('help')} ${vt('zoom')}.`;
  const flat = $<HTMLAnchorElement>('vr-flat');
  flat.textContent = vt('flat');
  flat.href = `${import.meta.env.BASE_URL}?${FLAT_PARAM}`;

  camera.position.set(0, EYE, 0);
  resize();
  window.addEventListener('resize', resize);
  mouseControls();
  renderer.setAnimationLoop(frame);
  audio.music('menu');
  loading.catch((error: unknown) => {
    reportProblem('vr-load', error);
    setNote(vt('loadFailed'));
  });

  const supported = await vrSupported();
  enterBtn.hidden = !supported;
  // Coming in before the valley is there would leave the player in the dark.
  await waitForValley();
  previewBtn.classList.toggle('main', !supported);
  previewBtn.addEventListener('click', enterPreview);
  if (!supported) {
    setNote(vt('noHeadset'));
    return;
  }
  enterBtn.addEventListener('click', () => void enterVr());
  // The game installed as an app may enter by itself: opening it counts as the
  // press. In a browser tab this is refused, and the button does it.
  void enterVr(true);
}

void boot();
