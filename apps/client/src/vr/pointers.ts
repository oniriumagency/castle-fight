import * as THREE from 'three';

/**
 * What the player points with: the ray of each controller (or of a pinching
 * hand, which the headset reports the same way), or the mouse on a normal
 * screen. It finds what is under each ray and tells it about hovers, presses
 * and releases.
 */

export interface Target {
  object: THREE.Object3D;
  /** Not there for the ray while this is false. */
  active(): boolean;
  hover?(on: boolean): void;
  press(pointer: Pointer): void;
}

export class Pointer {
  readonly ray = new THREE.Raycaster();
  target: Target | null = null;
  connected = false;
  source: XRInputSource | null = null;
  /** While something is held, nothing else is hovered. */
  busy = false;

  constructor(
    readonly line: THREE.Line | null,
    readonly dot: THREE.Mesh,
  ) {}

  pulse(strength: number, ms: number): void {
    const actuator = this.source?.gamepad?.hapticActuators?.[0] as unknown as { pulse?(strength: number, ms: number): Promise<boolean> } | undefined;
    void actuator?.pulse?.(strength, ms)?.catch(() => undefined);
  }
}

const REACH = 5;

export class Pointers {
  readonly all: Pointer[] = [];
  readonly targets = new Set<Target>();
  onRelease: (pointer: Pointer) => void = () => undefined;
  private readonly hands: { pointer: Pointer; object: THREE.Object3D }[] = [];
  private readonly mouse: Pointer;

  constructor(renderer: THREE.WebGLRenderer, rig: THREE.Group, scene: THREE.Scene) {
    for (let i = 0; i < 2; i++) {
      const object = renderer.xr.getController(i);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, -0.04), new THREE.Vector3(0, 0, -1)]),
        new THREE.LineBasicMaterial({ color: 0xffe3a0, transparent: true, opacity: 0.6, fog: false }),
      );
      line.renderOrder = 8;
      const wand = this.wand();
      object.add(line, wand);
      rig.add(object);
      const pointer = new Pointer(line, this.dot(scene));
      object.addEventListener('connected', (e) => {
        pointer.connected = true;
        pointer.source = (e as unknown as { data: XRInputSource }).data;
        // Tracked hands draw nothing of their own: only the ray.
        wand.visible = !pointer.source.hand;
      });
      object.addEventListener('disconnected', () => {
        // A controller that goes to sleep while holding a card lets go of it.
        this.onRelease(pointer);
        pointer.connected = false;
        pointer.source = null;
        this.aim(pointer, null);
      });
      object.addEventListener('selectstart', () => pointer.target?.press(pointer));
      object.addEventListener('selectend', () => this.onRelease(pointer));
      // Closing the hand on the grip grabs too: it is what many players try first.
      object.addEventListener('squeezestart', () => pointer.target?.press(pointer));
      object.addEventListener('squeezeend', () => this.onRelease(pointer));
      this.hands.push({ pointer, object });
      this.all.push(pointer);
    }
    this.mouse = new Pointer(null, this.dot(scene));
    this.all.push(this.mouse);
  }

  private wand(): THREE.Object3D {
    const group = new THREE.Group();
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.017, 0.13, 12), new THREE.MeshBasicMaterial({ color: 0x3a2a1c, fog: false }));
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.012, 14), new THREE.MeshBasicMaterial({ color: 0xe3b656, fog: false }));
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.016), new THREE.MeshBasicMaterial({ color: 0xffe6a0, fog: false }));
    ring.position.y = 0.066;
    gem.position.y = 0.086;
    group.add(grip, ring, gem);
    group.rotation.x = -Math.PI / 2;
    group.position.z = 0.05;
    return group;
  }

  private dot(scene: THREE.Scene): THREE.Mesh {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.007, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, depthTest: false, transparent: true }));
    dot.renderOrder = 10;
    dot.visible = false;
    scene.add(dot);
    return dot;
  }

  /** The mouse: `at` in -1..1 across the screen, or null when it is away. */
  aimMouse(at: THREE.Vector2 | null, camera: THREE.Camera): void {
    this.mouse.connected = !!at;
    if (at) this.mouse.ray.setFromCamera(at, camera);
  }
  /** True when the mouse pressed on something. */
  pressMouse(): boolean {
    this.mouse.target?.press(this.mouse);
    return !!this.mouse.target;
  }
  releaseMouse(): void {
    this.onRelease(this.mouse);
  }

  private aim(pointer: Pointer, target: Target | null): void {
    if (pointer.target === target) return;
    const old = pointer.target;
    pointer.target = target;
    if (old && !this.all.some((p) => p.target === old)) old.hover?.(false);
    if (target) {
      target.hover?.(true);
      pointer.pulse(0.15, 12);
    }
  }

  /** The first pressed-down thumbstick direction, up (positive) or down. */
  stick(): number {
    for (const { pointer } of this.hands) {
      const axes = pointer.source?.gamepad?.axes;
      const y = axes?.[3] ?? axes?.[1] ?? 0;
      if (Math.abs(y) > 0.3) return -y;
    }
    return 0;
  }

  update(presenting: boolean): void {
    if (presenting) {
      for (const { pointer, object } of this.hands) {
        object.updateWorldMatrix(true, false);
        pointer.ray.ray.origin.setFromMatrixPosition(object.matrixWorld);
        pointer.ray.ray.direction.set(0, 0, -1).transformDirection(object.matrixWorld);
      }
    }
    const list = [...this.targets].filter((t) => t.active());
    const objects = list.map((t) => t.object);
    for (const pointer of this.all) {
      const usable = pointer.connected && presenting === (pointer !== this.mouse);
      if (!usable || pointer.busy) {
        pointer.dot.visible = false;
        if (!pointer.busy) this.aim(pointer, null);
        continue;
      }
      pointer.ray.far = REACH;
      const hit = pointer.ray.intersectObjects(objects, true)[0];
      let owner: Target | null = null;
      for (let o: THREE.Object3D | null = hit?.object ?? null; o && !owner; o = o.parent) owner = list.find((t) => t.object === o) ?? null;
      this.aim(pointer, owner);
      pointer.dot.visible = !!hit;
      if (hit) pointer.dot.position.copy(hit.point);
      if (pointer.line) pointer.line.scale.z = hit ? hit.distance : 2.5;
    }
  }
}
