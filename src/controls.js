// Keyboard + mouse (pointer lock) and touch input.
// Touch: drag on the left half to move, drag on the right half to look,
// double-tap to jump.

export class Controls {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.pressed = new Set(); // keys pressed since last frame
    this.look = { dx: 0, dy: 0 };
    this.move = { x: 0, y: 0 }; // touch joystick
    this.locked = false;
    this.touchActive = false;
    this._touches = new Map();
    this._lastTap = 0;

    addEventListener('keydown', (e) => {
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    canvas.addEventListener('click', () => {
      if (!this.locked && canvas.requestPointerLock) canvas.requestPointerLock();
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.look.dx += e.movementX;
      this.look.dy += e.movementY;
    });

    const opts = { passive: false };
    canvas.addEventListener('touchstart', (e) => this._touch(e, 'start'), opts);
    canvas.addEventListener('touchmove', (e) => this._touch(e, 'move'), opts);
    canvas.addEventListener('touchend', (e) => this._touch(e, 'end'), opts);
    canvas.addEventListener('touchcancel', (e) => this._touch(e, 'end'), opts);
  }

  _touch(e, type) {
    e.preventDefault();
    this.touchActive = true;
    for (const t of e.changedTouches) {
      if (type === 'start') {
        const left = t.clientX < innerWidth / 2;
        this._touches.set(t.identifier, { left, x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY });
        const now = performance.now();
        if (now - this._lastTap < 300) this.pressed.add('Space');
        this._lastTap = now;
      } else if (type === 'move') {
        const s = this._touches.get(t.identifier);
        if (!s) continue;
        if (s.left) {
          this.move.x = Math.max(-1, Math.min(1, (t.clientX - s.x0) / 60));
          this.move.y = Math.max(-1, Math.min(1, -(t.clientY - s.y0) / 60));
        } else {
          this.look.dx += (t.clientX - s.x) * 2;
          this.look.dy += (t.clientY - s.y) * 2;
        }
        s.x = t.clientX;
        s.y = t.clientY;
      } else {
        const s = this._touches.get(t.identifier);
        if (s && s.left) this.move.x = this.move.y = 0;
        this._touches.delete(t.identifier);
      }
    }
  }

  down(code) { return this.keys.has(code); }
  wasPressed(code) { return this.pressed.has(code); }

  // Call once per frame after reading input.
  endFrame() {
    this.pressed.clear();
    this.look.dx = this.look.dy = 0;
  }
}
