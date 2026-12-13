import koffi from "koffi";

// Real keystrokes through the X server's XTest extension, the way scripts/park-pointer.ts reaches
// libX11: the window under the pointer takes them, as a person's keyboard would on a screen with no
// window manager (docs/testing.md, "The Linux source desktop").
const CONTROL_L = 0xffe3;
const KEY_W = 0x77;

/** Moves the pointer to x, y on the screen DISPLAY names, then presses and releases Ctrl+W. */
export function pressCtrlWAt(x: number, y: number): void {
  const x11 = koffi.load("libX11.so.6");
  const xtst = koffi.load("libXtst.so.6");
  const openDisplay = x11.func("void *XOpenDisplay(const char *name)");
  const toKeycode = x11.func("unsigned int XKeysymToKeycode(void *display, unsigned long keysym)");
  const sync = x11.func("int XSync(void *display, int discard)");
  const closeDisplay = x11.func("int XCloseDisplay(void *display)");
  const motion = xtst.func(
    "int XTestFakeMotionEvent(void *display, int screen, int x, int y, unsigned long delay)",
  );
  const key = xtst.func(
    "int XTestFakeKeyEvent(void *display, unsigned int keycode, int press, unsigned long delay)",
  );
  const display = openDisplay(null);
  if (!display) throw new Error(`No X screen answers at DISPLAY=${process.env.DISPLAY ?? ""}`);
  try {
    const control = toKeycode(display, CONTROL_L);
    const w = toKeycode(display, KEY_W);
    if (!control || !w) throw new Error("This X screen has no keycode for Ctrl or W");
    motion(display, -1, x, y, 0);
    sync(display, 0);
    key(display, control, 1, 0);
    key(display, w, 1, 0);
    key(display, w, 0, 0);
    key(display, control, 0, 0);
    sync(display, 0);
  } finally {
    closeDisplay(display);
  }
}
