/**
 * PC input: keyboard with remappable keybinds + mouse look (pointer lock),
 * left mouse fire, right mouse aim and mouse wheel hotbar cycling.
 */
import type { BuildPieceType, InputFrame, KeybindAction, Keybinds } from '../contracts';
import { DEFAULT_KEYBINDS, isBindableCode } from '../game/logic';

export interface InputEvents {
  onAnyGesture?(): void;
  onLockLost?(): void;
}

const PIECE_ACTIONS: Partial<Record<KeybindAction, BuildPieceType>> = {
  wall: 'wall',
  floor: 'floor',
  ramp: 'ramp',
  roof: 'roof',
};

const SLOT_ACTIONS: Partial<Record<KeybindAction, number>> = {
  slot1: 0,
  slot2: 1,
  slot3: 2,
  slot4: 3,
  slot5: 4,
  pickaxe: 5,
};

export class InputManager {
  readonly touchMode = false;
  enabled = false;

  private readonly canvas: HTMLCanvasElement;
  private readonly events: InputEvents;
  private bindings: Keybinds = { ...DEFAULT_KEYBINDS };
  private byCode = new Map<string, KeybindAction[]>();
  private readonly down = new Set<string>();
  private lookDX = 0;
  private lookDY = 0;
  private wheelSteps = 0;
  private locked = false;
  private jumpQueued = false;
  private mouseFire = false;
  private mouseAim = false;
  private edges = {
    interact: false,
    reload: false,
    pause: false,
    toggleBuild: false,
    buildRotate: false,
    dropItem: false,
    materialNext: false,
    edit: false,
  };
  private slotQueue: number | null = null;
  private pieceQueue: BuildPieceType | null = null;

  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onMouseDown: (e: MouseEvent) => void;
  private readonly onMouseUp: (e: MouseEvent) => void;
  private readonly onMouseMove: (e: MouseEvent) => void;
  private readonly onWheel: (e: WheelEvent) => void;
  private readonly onLockChange: () => void;
  private readonly onBlur: () => void;
  private readonly onContext: (e: Event) => void;

  constructor(canvas: HTMLCanvasElement, events: InputEvents = {}) {
    this.canvas = canvas;
    this.events = events;
    this.buildReverse();

    this.onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      this.events.onAnyGesture?.();
      // Pause always works, even while the game is paused (to resume).
      if (e.code === this.bindings.pause && !e.repeat) this.edges.pause = true;
      if (!this.enabled) return;
      if (this.isGameCode(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      const actions = this.byCode.get(e.code);
      if (actions) {
        for (const a of actions) this.handleDown(a);
      }
    };
    this.onKeyUp = (e: KeyboardEvent) => {
      this.down.delete(e.code);
    };
    this.onMouseDown = (e: MouseEvent) => {
      if (!this.enabled) return;
      this.events.onAnyGesture?.();
      if (e.button === 0) {
        if (!this.locked) {
          // First click on the game view captures the mouse (UI clicks are ignored).
          if (e.target === this.canvas) this.requestLock();
          return;
        }
        this.mouseFire = true;
      } else if (e.button === 2) {
        this.mouseAim = true;
      }
    };
    this.onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) this.mouseFire = false;
      if (e.button === 2) this.mouseAim = false;
    };
    this.onMouseMove = (e: MouseEvent) => {
      if (!this.enabled || !this.locked) return;
      this.lookDX += e.movementX || 0;
      this.lookDY += e.movementY || 0;
    };
    this.onWheel = (e: WheelEvent) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.wheelSteps += e.deltaY > 0 ? 1 : -1;
    };
    this.onLockChange = () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (was && !this.locked) {
        this.mouseFire = false;
        this.mouseAim = false;
        this.events.onLockLost?.();
      }
    };
    this.onBlur = () => this.releaseAll();
    this.onContext = (e: Event) => e.preventDefault();

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('pointerlockchange', this.onLockChange);
    canvas.addEventListener('contextmenu', this.onContext);
  }

  private isGameCode(code: string): boolean {
    return this.byCode.has(code) || code === 'Tab' || code === 'Space' || code.startsWith('Arrow');
  }

  private buildReverse(): void {
    this.byCode = new Map();
    for (const [action, code] of Object.entries(this.bindings) as Array<[KeybindAction, string]>) {
      if (!code) continue;
      const list = this.byCode.get(code) ?? [];
      list.push(action);
      this.byCode.set(code, list);
    }
  }

  /** Apply new keybindings (from settings). Held keys are released. */
  setKeybinds(binds: Keybinds): void {
    this.bindings = { ...binds };
    this.buildReverse();
    this.down.clear();
  }

  private handleDown(action: KeybindAction): void {
    switch (action) {
      case 'jump':
        this.jumpQueued = true;
        break;
      case 'interact':
        this.edges.interact = true;
        break;
      case 'reload':
        this.edges.reload = true;
        break;
      case 'build':
        this.edges.toggleBuild = true;
        break;
      case 'rotate':
        this.edges.buildRotate = true;
        break;
      case 'material':
        this.edges.materialNext = true;
        break;
      case 'drop':
        this.edges.dropItem = true;
        break;
      case 'edit':
        this.edges.edit = true;
        break;
      default: {
        const piece = PIECE_ACTIONS[action];
        if (piece) this.pieceQueue = piece;
        const slot = SLOT_ACTIONS[action];
        if (slot !== undefined) this.slotQueue = slot;
        break;
      }
    }
  }

  get isLocked(): boolean {
    return this.locked;
  }

  requestLock(): void {
    if (this.locked) return;
    try {
      const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (res && typeof res.catch === 'function') res.catch(() => undefined);
    } catch {
      /* pointer lock needs a user gesture */
    }
  }

  exitLock(): void {
    if (document.pointerLockElement === this.canvas) {
      try {
        document.exitPointerLock();
      } catch {
        /* ignore */
      }
    }
    this.locked = false;
    this.mouseFire = false;
    this.mouseAim = false;
  }

  releaseAll(): void {
    this.down.clear();
    this.mouseFire = false;
    this.mouseAim = false;
    this.jumpQueued = false;
    this.lookDX = 0;
    this.lookDY = 0;
    this.wheelSteps = 0;
    for (const k of Object.keys(this.edges) as Array<keyof typeof this.edges>) this.edges[k] = false;
    this.slotQueue = null;
    this.pieceQueue = null;
  }

  /** Queue a jump / glider-open press (used by debug commands and HUD clicks). */
  queueJump(): void {
    this.jumpQueued = true;
  }

  consumeWheel(): number {
    const w = this.wheelSteps;
    this.wheelSteps = 0;
    return w;
  }

  /** Build one frame and consume accumulated look deltas, edges and queues. */
  poll(): InputFrame {
    const held = (a: KeybindAction): boolean => this.enabled && this.down.has(this.bindings[a]);
    let moveX = 0;
    let moveZ = 0;
    if (this.enabled) {
      // Note: Dropfall's player math uses +moveX for a left strafe.
      if (held('left')) moveX += 1;
      if (held('right')) moveX -= 1;
      if (held('forward')) moveZ += 1;
      if (held('back')) moveZ -= 1;
    }
    const frame: InputFrame = {
      moveX,
      moveZ,
      lookX: this.lookDX,
      lookY: this.lookDY,
      fire: this.enabled && this.mouseFire,
      aim: this.enabled && this.mouseAim,
      jump: this.enabled && this.jumpQueued,
      sprint: held('sprint') || (this.enabled && this.down.has('ShiftRight')),
      interact: this.enabled && this.edges.interact,
      reload: this.enabled && this.edges.reload,
      pause: this.edges.pause,
      toggleBuild: this.enabled && this.edges.toggleBuild,
      buildRotate: this.enabled && this.edges.buildRotate,
      dropItem: this.enabled && this.edges.dropItem,
      materialNext: this.enabled && this.edges.materialNext,
      slotIndex: this.enabled ? this.slotQueue : null,
      pieceRequest: this.enabled ? this.pieceQueue : null,
      edit: this.enabled && this.edges.edit,
      editHeld: held('edit'),
    };
    this.lookDX = 0;
    this.lookDY = 0;
    this.wheelSteps = 0;
    this.jumpQueued = false;
    for (const k of Object.keys(this.edges) as Array<keyof typeof this.edges>) this.edges[k] = false;
    this.slotQueue = null;
    this.pieceQueue = null;
    return frame;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('pointerlockchange', this.onLockChange);
    this.canvas.removeEventListener('contextmenu', this.onContext);
  }
}

export { isBindableCode };
