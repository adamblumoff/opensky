// Linux input is deliberately unprivileged. Never interpolate a prompt into a shell.
const { execFile, spawn } = require("node:child_process");
const { homedir } = require("node:os");

function run(file, args, stdin) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { encoding: "buffer", timeout: 6000, maxBuffer: 48 * 1024 * 1024 },
      (error, out) => {
        if (error)
          return reject(
            Error(
              error.code === "ENOENT"
                ? "Install " + file + " to use this command."
                : file + " failed. Check your desktop session and permissions.",
            ),
          );
        resolve(out);
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}
const symbols = {
  enter: "Return",
  tab: "Tab",
  backspace: "BackSpace",
  space: "space",
  escape: "Escape",
  delete: "Delete",
  home: "Home",
  end: "End",
  left: "Left",
  up: "Up",
  down: "Down",
  right: "Right",
  pageup: "Prior",
  pagedown: "Next",
  "-": "minus",
  "=": "equal",
  ",": "comma",
  ".": "period",
  "/": "slash",
};
const modifiers = {
  ctrl: "ctrl",
  primary: "ctrl",
  alt: "alt",
  shift: "shift",
  meta: "super",
};
function chord(value) {
  const parts = value
    .toLowerCase()
    .split("+")
    .map((s) => s.trim());
  const key = parts.pop();
  if (
    parts.length > 4 ||
    parts.some((k) => !Object.hasOwn(modifiers, k)) ||
    (!/^[a-z0-9]$/.test(key) && !Object.hasOwn(symbols, key))
  )
    throw Error("Unsupported shortcut");
  return { mods: parts.map((k) => modifiers[k]), key: symbols[key] || key };
}
const apps = {
  files: ["xdg-open", homedir()],
  browser: ["xdg-open", "https://www.google.com"],
  mail: ["xdg-email"],
  calculator: ["gnome-calculator"],
  calendar: ["gnome-calendar"],
  notes: ["obsidian"],
  chrome: ["chromium"],
  music: ["spotify"],
  spotify: ["spotify"],
  slack: ["slack"],
  camera: ["snapshot"],
  settings: ["omarchy-menu"],
  textedit: ["gnome-text-editor"],
  notepad: ["gnome-text-editor"],
};
function launch(name) {
  if (!Object.hasOwn(apps, name)) throw Error("Unknown Linux application");
  const [bin, ...args] = apps[name];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: "ignore", detached: true });
    child.once("error", () =>
      reject(Error("Could not open " + bin + ". Is it installed?")),
    );
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
function contains(bounds, point) {
  return (
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y < bounds.y + bounds.height
  );
}

// Hyprland reports physical modes, but cursorpos and dispatch use logical pixels.
function atPointer(monitors, point, expected) {
  for (const m of monitors) {
    if (
      m.disabled ||
      m.dpmsStatus === false ||
      (m.mirrorOf && m.mirrorOf !== "none")
    )
      continue;
    const { name, x, y, width, height, scale, transform } = m;
    if (!name || !(scale > 0)) continue;
    const rotated = transform % 2 === 1;
    const output = {
      name,
      x,
      y,
      scale,
      transform: transform ?? 0,
      physicalWidth: width,
      physicalHeight: height,
      width: Math.round((rotated ? height : width) / scale),
      height: Math.round((rotated ? width : height) / scale),
    };
    if (!contains(output, point)) continue;
    if (expected && Object.keys(output).some((k) => output[k] !== expected[k]))
      throw Error("Paused · Display changed. Try again on this screen.");
    return output;
  }
  throw Error("Move the pointer onto an active display and try again.");
}

function linux(env = process.env, exec = run) {
  const hypr = Boolean(env.HYPRLAND_INSTANCE_SIGNATURE);
  function supported() {
    if (!hypr && env.WAYLAND_DISPLAY)
      throw Error("Input requires Hyprland or an X11 session.");
  }
  async function dispatch(expr) {
    const output = await exec("hyprctl", ["dispatch", expr]);
    if (output.toString().trim() !== "ok")
      throw Error("Hyprland rejected the action. Check your Hyprland version.");
  }
  return {
    hypr,
    launch,
    typing: () => false,
    async barFocused() {
      const window = JSON.parse(await exec("hyprctl", ["-j", "activewindow"]));
      return window.pid === process.pid;
    },
    async release(expected) {
      if (!hypr) return;
      // The globally last window can be on the other display and warp the pointer.
      const point = await this.cursor();
      const [monitors, clients] = await Promise.all(
        ["monitors", "clients"].map(async (what) =>
          JSON.parse(await exec("hyprctl", ["-j", what])),
        ),
      );
      const output = atPointer(monitors, point, expected);
      const m = monitors.find((m) => m.name === output.name);
      const workspace = m.specialWorkspace?.id || m.activeWorkspace.id;
      const previous = clients
        .filter(
          (w) =>
            w.monitor === m.id &&
            w.workspace.id === workspace &&
            w.mapped &&
            !w.hidden &&
            w.pid !== process.pid &&
            w.focusHistoryID >= 0,
        )
        .sort((a, b) => a.focusHistoryID - b.focusHistoryID)[0];
      if (!previous) return false;
      if (!/^0x[0-9a-f]+$/i.test(previous.address))
        throw Error("Invalid window address");
      await dispatch(
        'hl.dsp.focus({ window = "address:' + previous.address + '" })',
      );
      return true;
    },
    async cursor() {
      const { x, y } = JSON.parse(await exec("hyprctl", ["-j", "cursorpos"]));
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw Error("Cannot read the Hyprland pointer.");
      return { x, y };
    },
    contains,
    async monitor(point, expected) {
      const [raw, cursor] = await Promise.all([
        exec("hyprctl", ["-j", "monitors"]),
        point ?? this.cursor(),
      ]);
      return atPointer(JSON.parse(raw), cursor, expected);
    },
    async checkKeyboard(output) {
      const win = JSON.parse(await exec("hyprctl", ["-j", "activewindow"]));
      if (
        !win.at ||
        win.pid === process.pid ||
        !contains(output, {
          x: win.at[0] + win.size[0] / 2,
          y: win.at[1] + win.size[1] / 2,
        })
      )
        throw Error("Focus a window on the display under the pointer first.");
    },
    async screenshot(output, scale) {
      if (!output) throw Error("Choose a display to capture.");
      const args = ["-o", output, "-t", "png", "-l", "1"];
      if (scale != null) args.push("-s", String(scale));
      return exec("grim", [...args, "-"]);
    },
    async videoFrame(output) {
      await this.monitor(null, output);
      return exec("grim", ["-o", output.name, "-t", "jpeg", "-q", "85", "-"]);
    },
    async move({ x, y }) {
      supported();
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y))
        throw Error("Invalid pointer coordinates.");
      if (hypr)
        return dispatch("hl.dsp.cursor.move({ x = " + x + ", y = " + y + " })");
      await exec("xdotool", ["mousemove", String(x), String(y)]);
    },
    async click(_, button, count) {
      supported();
      if (hypr) {
        for (let i = 0; i < count; i++)
          await exec("wlrctl", ["pointer", "click", button]);
      } else
        await exec("xdotool", [
          "click",
          "--repeat",
          String(count),
          button === "right" ? "3" : "1",
        ]);
    },
    async scroll(dy) {
      supported();
      if (!dy) return;
      const steps = Math.sign(dy) * Math.max(1, Math.round(Math.abs(dy) / 100));
      if (hypr) await exec("wlrctl", ["pointer", "scroll", String(steps), "0"]);
      else
        await exec("xdotool", [
          "click",
          "--repeat",
          String(Math.abs(steps)),
          "--delay",
          "12",
          dy > 0 ? "5" : "4",
        ]);
    },
    async press(value) {
      supported();
      const { mods, key } = chord(value);
      if (hypr)
        await exec("wtype", [
          ...mods.flatMap((m) => ["-M", m]),
          "-k",
          key,
          ...mods.reverse().flatMap((m) => ["-m", m]),
        ]);
      else
        await exec("xdotool", [
          "key",
          "--clearmodifiers",
          [...mods, key].join("+"),
        ]);
    },
    async type(text) {
      supported();
      if (hypr) await exec("wtype", ["-"], text);
      else await exec("xdotool", ["type", "--delay", "0", "--file", "-"], text);
    },
  };
}
module.exports = { linux, chord };
