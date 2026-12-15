// On remap XWayland can leave focus at PointerRoot even though Hyprland
// reports the bar as active. Then typing only works while hovering the bar.
// Only repair that state. Never replace another client's keyboard focus.
const ffi = require("koffi");
const xcb = ffi.load("libxcb.so.1");
const connect = xcb.func("void *xcb_connect(const char *, int *)");
const disconnect = xcb.func("void xcb_disconnect(void *)");
const cookie = ffi.struct({ sequence: "uint32" });
const query = xcb.func("xcb_get_input_focus", cookie, ["void *"]);
const read = xcb.func("xcb_get_input_focus_reply", "void *", [
  "void *",
  cookie,
  "void *",
]);
const set = xcb.func("xcb_set_input_focus_checked", cookie, [
  "void *",
  "uint8",
  "uint32",
  "uint32",
]);
const check = xcb.func("xcb_request_check", "void *", ["void *", cookie]);
const POINTER_ROOT = 1;
const CURRENT_TIME = 0;

module.exports = function focusBar(handle) {
  const connection = connect(null, null);
  if (!connection) return;
  try {
    const reply = read(connection, query(connection), null);
    if (!reply) return;
    // xcb_get_input_focus_reply_t starts with an 8-byte X11 reply header.
    const focused = ffi.decode(reply, 8, "uint32");
    ffi.free(reply);
    if (focused !== POINTER_ROOT) return;
    const change = set(
      connection,
      POINTER_ROOT,
      handle.readUInt32LE(),
      CURRENT_TIME,
    );
    const error = check(connection, change);
    if (error) ffi.free(error);
  } finally {
    disconnect(connection);
  }
};
