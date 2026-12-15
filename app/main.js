const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  systemPreferences,
  safeStorage,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  Menu,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const { local, programs, validate } = require("./commands");
const Live = require("./realtime");
const { Gemini } = require("./gemini");
const LocalVision = require("./local-vision");
const MiniCPM = require("./minicpm");
const { Vercel, gatewayModels } = require("./vercel");
const { ready, discover } = require("./local-services");
const { Subscription, Server } = require("./codex");
const { OpenRouter, catalog } = require("./openrouter");
const {
  modelSettings,
  credentials,
  readKey,
  saveConfig,
  codexModels,
  liveModels,
  defaults,
} = require("./providers");
const { permissions } = require("./permissions");
const { captureImage, captureModelFrame } = require("./hypr-capture");
const { Visibility } = require("./visibility");
let visibility;
// Keep action coordinates on the display seen by the model. Idle live video
// may follow the pointer again after the current turn finishes.
let taskOutput, lastFrameOutput, recordingOutput;
const provider = () =>
  config.provider ||
  (process.env.OPENAI_API_KEY || config.secret
    ? "api"
    : process.env.OPENROUTER_API_KEY || config.routerSecret
      ? "openrouter"
      : process.env.AI_GATEWAY_API_KEY || config.gatewaySecret
        ? "vercel"
        : "chatgpt");
let auth;
async function account(login) {
  auth?.close("Sign-in cancelled.");
  const client = (auth = new Server());
  try {
    const list = async () =>
      codexModels((await client.request("model/list")).data);
    if (await client.account()) return await list();
    if (!login) return [];
    const { authUrl, loginId } = await client.request("account/login/start", {
      type: "chatgpt",
    });
    const url = new URL(authUrl);
    if (url.origin !== "https://auth.openai.com")
      throw Error("Unexpected sign-in location.");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Sign-in timed out. Try again.")),
        180000,
      );
      client.onError = (message) => {
        clearTimeout(timer);
        reject(Error(message));
      };
      client.onEvent = ({ method, params }) => {
        if (method !== "account/login/completed" || params.loginId !== loginId)
          return;
        clearTimeout(timer);
        if (params.success) resolve(true);
        else reject(Error("Sign-in was cancelled."));
      };
      shell.openExternal(authUrl).catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    return await list();
  } finally {
    client.close();
    if (auth === client) auth = null;
  }
}
ipcMain.handle("account", (_, login) => account(login));
const linux = process.platform === "linux";
const driver = linux ? require("./linux").linux() : require("./native");
const nativeCapture = driver.hypr
  ? require("./native-capture").captureHelper(app.isPackaged)
  : undefined;
// Keep overlay bounds and input transparency under XWayland. Hyprland handles
// actual input and capture, including native Wayland clients.
if (driver.hypr) app.commandLine.appendSwitch("ozone-platform", "x11");
const mac = process.platform === "darwin";
let bar,
  overlay,
  tray,
  live,
  voice = false,
  busy = false,
  epoch = 0,
  previous,
  escapeTime = 0,
  idleTimer,
  clearMarks;
let config = {},
  configPath,
  shortcut;
const ui = (name, data) =>
  !bar.isDestroyed() && bar.webContents.send("ui", name, data);
const status = (text) => ui("status", text);
const primary = () => screen.getPrimaryDisplay();
const apiKey = () => readKey(provider(), config, safeStorage);
const permissionState = () =>
  permissions(process.platform, systemPreferences, driver.hypr);
function settings() {
  return {
    provider: provider(),
    models: modelSettings(config),
    liveModels,
    credentials: credentials(config),
    preferences: config.preferences || "",
    slow: !!config.slow,
    speed: config.speed || "",
    shortcut,
    autoListen: !!config.autoListen,
    onboarded: !!config.onboarded,
    platform: process.platform,
    hypr: !!driver.hypr,
    permissions: permissionState(),
  };
}
ipcMain.handle("gatewayModels", async () => {
  const [models, speech] = await Promise.all([
    gatewayModels().catch(() => []),
    ready("whisper").then(
      () => true,
      () => false,
    ),
  ]);
  return { models, speech };
});
let routerList;
ipcMain.handle("routerModels", async () => {
  routerList = await catalog();
  return routerList;
});
ipcMain.handle("permissions", (_, action) => {
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  if (action === "mic" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
  if (action === "mic" && process.platform === "win32")
    shell.openExternal("ms-settings:privacy-microphone");
  if (action === "help" && linux)
    shell.openExternal(
      "https://github.com/saadkamal/opensky/blob/main/docs/linux.md",
    );
  return permissionState();
});
ipcMain.handle("testScreen", async () => {
  if (driver.hypr) {
    const output = await driver.monitor();
    return captureImage(driver, nativeImage, output, "test");
  }
  return false;
});
function position(height, a = primary().workArea) {
  bar.setBounds({
    x: Math.round(a.x + (a.width - 480) / 2),
    y: a.y + (driver.hypr ? 40 : 12),
    width: 480,
    height,
  });
}
async function show() {
  if (visibility) visibility.parked = false;
  if (!bar.isFocused()) previous = driver.active?.();
  if (driver.hypr) {
    const token = epoch;
    const output = await driver.monitor().catch(() => null);
    if (token !== epoch || bar.isDestroyed()) return;
    // Show first. Hyprland applies its window rules to the focused display
    // when XWayland maps the window, overriding any earlier setBounds.
    if (!bar.isVisible()) {
      bar.show();
      await delay(35);
      if (token !== epoch || bar.isDestroyed() || !bar.isVisible()) return;
    }
    const b = bar.getBounds();
    if (
      output &&
      !driver.contains(output, { x: b.x + b.width / 2, y: b.y + b.height / 2 })
    ) {
      position(b.height, output);
    }
  }
  bar.show();
  bar.focus();
  ui("focus");
  if (driver.hypr) {
    const token = epoch;
    try {
      if (
        (await driver.barFocused()) &&
        token === epoch &&
        !bar.isDestroyed() &&
        bar.isVisible()
      )
        require("./xwayland-focus")(bar.getNativeWindowHandle());
    } catch (error) {
      console.warn("Could not restore XWayland focus:", error.message);
    }
  }
}
// XWayland can retain X focus after Hyprland has focused a Wayland client.
const barFocused = () => (driver.hypr ? driver.barFocused() : bar.isFocused());
async function release() {
  if (!(await barFocused())) return;
  if (driver.hypr) {
    if (!(await driver.release(taskOutput))) visibility.park(null, true);
    return;
  }
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
function watchEscape() {
  if (!globalShortcut.isRegistered("Escape"))
    globalShortcut.register("Escape", () => {
      const now = Date.now();
      if (now - escapeTime < 1000) {
        stop();
        bar.hide();
      } else {
        stop();
        watchEscape();
        setTimeout(() => {
          if (!busy && !voice) globalShortcut.unregister("Escape");
        }, 1050);
        status("Paused · Esc again to close");
      }
      escapeTime = now;
    });
}
function cancel() {
  disarm();
  epoch++;
  taskOutput = lastFrameOutput = recordingOutput = null;
  ui("cancel");
  if (!overlay.isDestroyed()) {
    overlay.hide();
    overlay.webContents.send("clear");
  }
}
function stop(message = "") {
  nativeCapture?.close();
  clearTimeout(idleTimer);
  cancel();
  live?.close();
  live = null;
  voice = busy = false;
  visibility?.restore();
  tray?.setToolTip("Opensky");
  globalShortcut.unregister("Escape");
  ui("reset");
  status(message);
}
function listeningTip() {
  return liveModels[provider()] || provider() === "minicpm"
    ? "Opensky · Sharing screen and microphone"
    : "Opensky · Listening";
}
function finish(message) {
  taskOutput = null;
  visibility?.restore();
  tray?.setToolTip(voice ? listeningTip() : "Opensky");
  disarm();
  busy = false;
  status(message);
  ui("busy", false);
  if (!voice) {
    globalShortcut.unregister("Escape");
    ui("release");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      live?.close();
      live = null;
    }, 90000);
  }
}
// Only monitor physical input while a model is deciding what to do.
const cursor = () =>
  driver.hypr ? driver.cursor() : screen.getCursorScreenPoint();
let monitor;
function disarm() {
  clearInterval(monitor);
  monitor = null;
}
function arm() {
  if (driver.hypr && voice) taskOutput ??= lastFrameOutput;
  disarm();
  let origin,
    reading = false;
  const id = (monitor = setInterval(
    async () => {
      if (reading) return;
      reading = true;
      let current, focused;
      try {
        [current, focused] = await Promise.all([cursor(), barFocused()]);
      } catch (e) {
        if (id === monitor) stop(e.message);
        return;
      } finally {
        reading = false;
      }
      if (id !== monitor) return;
      origin ??= current;
      if (bar.isDestroyed()) return disarm();
      if (distance(origin, current) > 6 || driver.typing() || focused) {
        live?.interrupt();
        finish("Paused · You took control");
      }
    },
    driver.hypr ? 140 : 45,
  ));
}
let requestId = 0;
const requests = new Map();
ipcMain.on("result", (_, id, value, error) => requests.get(id)?.(value, error));
ipcMain.handle("recordFrame", async (event, id) => {
  if (
    !driver.hypr ||
    event.sender !== bar.webContents ||
    !recordingOutput ||
    !requests.has(id)
  )
    throw Error("Recording stopped.");
  const output = recordingOutput;
  const bytes = await driver.videoFrame(output);
  if (output !== recordingOutput || !requests.has(id))
    throw Error("Recording stopped.");
  return bytes;
});
async function media(kind, arg, output) {
  if (driver.hypr && kind !== "record") {
    const token = epoch;
    const selected = output ?? (await driver.monitor(null, taskOutput));
    if (token !== epoch) return "";
    const image =
      kind === "frame"
        ? await captureModelFrame(
            driver,
            nativeImage,
            selected,
            nativeCapture,
            () => token === epoch,
          )
        : await captureImage(driver, nativeImage, selected, kind, arg);
    if (token !== epoch) return "";
    if (kind === "frame") {
      lastFrameOutput = selected;
      if (busy) taskOutput ??= selected;
    }
    return image;
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(
      () => requests.get(id)?.(null, "Screen capture timed out."),
      25000,
    );
    requests.set(id, (value, error) => {
      clearTimeout(timer);
      requests.delete(id);
      if (error) reject(Error(error));
      else resolve(value);
    });
    ui("media", { id, kind, arg });
  });
}
async function mark(s, { x, y, width, height }) {
  if (!overlay.isVisible()) {
    const token = epoch;
    overlay.setBounds({ x, y, width, height });
    overlay.showInactive();
    if (driver.hypr) {
      await delay(35);
      if (token !== epoch || !overlay.isVisible()) return;
      overlay.setBounds({ x, y, width, height });
    }
  }
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    overlay.hide();
    overlay.webContents.send("clear");
  }, 7000);
}
async function openProgram(name) {
  if (linux) return driver.launch(name);
  const target = programs[name][mac ? 0 : 1];
  if (mac) await promisify(execFile)("/usr/bin/open", ["-a", target]);
  else if (target.endsWith(".exe"))
    await new Promise((resolve, reject) => {
      const child = require("node:child_process").spawn(target, [], {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  else await shell.openExternal(target);
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
async function act(steps, localOnly = false) {
  disarm();
  const token = epoch;
  let last = await cursor(),
    result = "";
  const bounds = driver.hypr
    ? await driver.monitor(
        last,
        taskOutput ?? (localOnly ? null : lastFrameOutput),
      )
    : primary().bounds;
  const check = async () => {
    const [current, focused] = await Promise.all([cursor(), barFocused()]);
    if (token !== epoch) throw Error("Cancelled");
    if (driver.hypr && !driver.contains(bounds, current))
      throw Error("Paused · Pointer moved to another display.");
    if (distance(last, current) > 5 || focused || driver.typing())
      throw Error("Paused · You took control");
  };
  for (const s of validate(steps)) {
    const a = s.action;
    if (token !== epoch) throw Error("Cancelled");
    if (!["label", "line", "box", "open", "record"].includes(a)) await check();
    status(a.replaceAll("_", " ") + "…");
    if (["label", "box", "line"].includes(a)) {
      await mark(s, bounds);
      continue;
    }
    if (a === "copy_region") {
      if (driver.hypr && visibility.park(null, true)) await delay(55);
      if (token !== epoch) return;
      const data = await media("crop", s, bounds);
      await check();
      const image = driver.hypr ? data : nativeImage.createFromDataURL(data);
      if (image.isEmpty()) throw Error("No image to copy.");
      const png = new Blob([image.toPNG()], { type: "image/png" });
      await clipboard.write([new ClipboardItem({ "image/png": png })]);
      result = driver.hypr
        ? "Screenshot copied · " + bounds.name
        : "Screenshot copied";
      continue;
    }
    if (a === "record") {
      if (driver.hypr && visibility.park(null, true)) await delay(55);
      if (token !== epoch) return;
      if (driver.hypr) recordingOutput = bounds;
      const data = await media("record", s.seconds).finally(() => {
        if (token === epoch) recordingOutput = null;
      });
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Opensky-" + Date.now() + ".webm",
      );
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, Buffer.from(data));
      result = "Saved " + file;
      continue;
    }
    if (a === "open") {
      await openProgram(s.text);
      if (!localOnly) await delay(220);
      continue;
    }
    if (a === "wait") {
      await delay(400);
      continue;
    }
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
      throw Error("Allow Accessibility in Settings to control apps.");
    if (
      s.x != null &&
      (a === "move" || a.includes("click") || a === "scroll")
    ) {
      const p = {
        x:
          bounds.x +
          Math.min(bounds.width - 1, Math.round((s.x * bounds.width) / 1000)),
        y:
          bounds.y +
          Math.min(bounds.height - 1, Math.round((s.y * bounds.height) / 1000)),
      };
      const start = last;
      const frames = config.slow ? 16 : 1;
      for (let i = 1; i <= frames; i++) {
        await check();
        last = {
          x: Math.round(start.x + ((p.x - start.x) * i) / frames),
          y: Math.round(start.y + ((p.y - start.y) * i) / frames),
        };
        await driver.move(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
        );
        if (frames > 1) await delay(12);
      }
      if (a.includes("click")) {
        await delay(15);
        await check();
      }
    }
    if ((a.includes("click") || a === "scroll") && visibility.park(last)) {
      await delay(35);
      await check();
    }
    if (a.includes("click")) {
      await driver.click(
        last,
        a === "right_click" ? "right" : "left",
        a === "double_click" ? 2 : 1,
      );
    }
    if (a === "scroll") await driver.scroll(s.dy);
    if (driver.hypr && (a === "press" || a === "type")) {
      await driver.checkKeyboard(bounds);
      await check();
    }
    if (a === "press") await driver.press(s.text);
    if (a === "type") {
      for (const chunk of linux ? [s.text] : s.text.match(/.{1,60}/gsu)) {
        await check();
        await driver.type(chunk);
        await delay(12);
      }
    }
    if (!localOnly) await delay(config.slow ? 250 : 55);
  }
  return result;
}
function configured() {
  return Boolean(
    config.provider ||
    config.secret ||
    process.env.OPENAI_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.AI_GATEWAY_API_KEY,
  );
}
function connect() {
  if (!configured())
    throw Error(
      "Choose a connection in Settings and save before sharing your screen.",
    );
  clearTimeout(idleTimer);
  if (live) return live;
  const mode = provider();
  const key = apiKey();
  if (mode === "vercel" && !key)
    throw Error("Add your Vercel AI Gateway API key in Settings.");
  if (mode === "openrouter" && !key)
    throw Error("Add your OpenRouter API key in Settings.");
  if (mode === "api" && !key)
    throw Error(
      "Add an OpenAI API key in Settings for voice and screen requests.",
    );
  const Client = {
    chatgpt: Subscription,
    api: Live,
    gemini: Gemini,
    routerlive: Gemini,
    ollama: LocalVision,
    studio: LocalVision,
    minicpm: MiniCPM,
    openrouter: OpenRouter,
    vercel: Vercel,
  }[mode];
  let settled;
  function prepare() {
    if (visibility.park(null, driver.hypr)) {
      tray.setToolTip(voice ? listeningTip() : "Opensky · Working");
      settled = delay(55);
    }
  }
  return (live = new Client(key, {
    prepare,
    provider: mode,
    model: modelSettings(config)[mode],
    speed: config.speed,
    selected: (model) => ui("model", model),
    audioEnabled: !!config.routerAudio,
    preferences: config.preferences || "",
    cancel,
    act,
    done: finish,
    preview: () => visibility?.restore(),
    error: (message) => {
      stop(message);
      if (
        mode === "chatgpt" &&
        /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
          message,
        )
      )
        ui("reconnect");
    },
    status: (text) => {
      busy = true;
      ui("busy", true);
      watchEscape();
      status(text);
    },
    frame: async (background = false) => {
      const token = epoch;
      // Keep the sharing indicator and Stop button visible between commands.
      if (background !== true) prepare();
      await settled;
      if (token !== epoch) return "";
      return media("frame");
    },
    arm,
  }));
}
let startVoice = process.argv.includes("--talk");
ipcMain.handle("settings", () => {
  const result = { ...settings(), startVoice };
  startVoice = false;
  return result;
});
ipcMain.handle("localModels", (_, id) => discover(id));
ipcMain.handle("localGuide", () =>
  shell.openExternal(
    "https://github.com/saadkamal/opensky/blob/main/docs/local.md",
  ),
);
ipcMain.handle("getKey", (_, id) => {
  if (id === "vercel")
    return shell.openExternal(
      "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
    );
  if (id === "gemini")
    return shell.openExternal("https://aistudio.google.com/apikey");
  if (id === "routerlive" || id === "openrouter")
    return shell.openExternal("https://openrouter.ai/settings/keys");
  if (id === "api")
    return shell.openExternal("https://platform.openai.com/api-keys");
});
ipcMain.handle("save", (_, prefs) => {
  const next = saveConfig(config, prefs, safeStorage);
  if (prefs.provider === "openrouter") {
    const entry = routerList?.find((m) => m.id === prefs.model);
    next.routerAudio = entry?.audio ?? prefs.model === defaults.openrouter;
    if (!next.routerAudio) next.autoListen = false;
  }
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  stop();
  return settings();
});
ipcMain.on("resize", (_, h) => {
  if (bar.isDestroyed()) return;
  const height = Math.max(82, Math.min(670, Math.ceil(h)));
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.height !== height || bounds.y !== y)
    bar.setBounds({ ...bounds, y, width: 480, height });
});
ipcMain.on("stop", () => stop());
ipcMain.on("hide", () => {
  stop();
  bar.hide();
});
ipcMain.on("audio", (_, bytes) => {
  if (voice) live?.audio(bytes);
});
ipcMain.handle("voice", async () => {
  const requested = epoch;
  if (provider() === "api" && !apiKey())
    throw Error("Add an OpenAI API key in Settings first.");
  let client;
  try {
    client = connect();
  } catch (e) {
    if (provider() === "chatgpt") ui("reconnect");
    throw e;
  }
  if (mac && !(await systemPreferences.askForMediaAccess("microphone")))
    throw Error("Allow microphone access in System Settings.");
  if (requested !== epoch) return;
  if (client.voiceReady) {
    watchEscape();
    ui("busy", true);
    status(
      provider() === "chatgpt"
        ? "Connecting to ChatGPT…"
        : liveModels[provider()]
          ? "Connecting to Gemini Live…"
          : provider() === "openrouter"
            ? "Preparing OpenRouter…"
            : provider() === "minicpm"
              ? "Loading MiniCPM Live…"
              : "Checking local Whisper…",
    );
    await client.voiceReady();
  }
  if (requested !== epoch) return;
  await release();
  if (requested !== epoch) return;
  voice = true;
  ui("busy", false);
  tray.setToolTip(listeningTip());
  watchEscape();
  status("Listening…");
  return { capture: !driver.hypr, rate: client.rate || 24000 };
});
// Prepare the local CLI during typing. No microphone, frames or prompt are sent.
ipcMain.on("warm", () => {
  if (!configured() || provider() !== "chatgpt" || live || busy || voice)
    return;
  try {
    const candidate = connect();
    const report = candidate.error;
    candidate.error = (message) => {
      if (busy || voice) report(message);
      else if (live === candidate) {
        live = null;
        if (
          /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
            message,
          )
        )
          ui("reconnect");
      }
    };
    idleTimer = setTimeout(() => {
      if (live === candidate) {
        candidate.close();
        live = null;
      }
    }, 90000);
  } catch (e) {
    if (/Codex CLI/.test(e.message)) ui("reconnect");
  }
});
ipcMain.on("command", async (_, input) => {
  if (!input.trim()) return;
  const step = local(input);
  if (!step && !configured()) {
    ui("setup", input);
    return;
  }
  if (live) live.interrupt();
  else cancel();
  watchEscape();
  clearTimeout(idleTimer);
  const token = epoch;
  busy = true;
  ui("busy", true);
  try {
    if (driver.hypr) {
      const selected = await driver.monitor();
      if (token !== epoch) return;
      taskOutput = selected;
    }
    // Dispatching focus can warp the pointer to the center of another window.
    // Hide the bar instead when the command depends on the original location.
    if (
      driver.hypr &&
      ["copy_region", "record", "click", "scroll"].includes(step?.action)
    ) {
      if (visibility.park(null, true)) await delay(55);
    } else if (!driver.hypr || step?.action !== "label") await release();
    if (token !== epoch) return;

    if (step) {
      if (!["label", "open", "record", "copy_region"].includes(step.action))
        await delay(35);
      if (token !== epoch) return;
      const result = await act([step], true);
      if (token === epoch) finish(result || "Done");
    } else {
      const client = connect();
      await client.ask(input).catch((e) => client.fail(e.message));
    }
  } catch (e) {
    if (token === epoch) stop(e.message);
  }
});
function windowFor(file, options) {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
    ...options,
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file + ".html"));
  return win;
}
if (!app.requestSingleInstanceLock() || process.argv.includes("--stop"))
  app.quit();
else
  app.whenReady().then(() => {
    configPath = path.join(app.getPath("userData"), "preferences.json");
    if (fs.existsSync(configPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (saved && typeof saved === "object") config = saved;
      } catch {
        console.warn("Could not read preferences. Using defaults.");
      }
    }
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        if (req.frame !== bar.webContents.mainFrame) return callback({});
        try {
          if (driver.hypr) return callback({});
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 0, height: 0 },
          });
          const video =
            sources.find((s) => s.display_id === String(primary().id)) ||
            (sources.length === 1 ? sources[0] : null);
          callback(video ? { video } : {});
        } catch {
          callback({});
        }
      },
    );
    overlay = windowFor("overlay", { focusable: false, ...primary().bounds });
    overlay.setIgnoreMouseEvents(true);
    bar = windowFor("bar", {
      width: 480,
      height: 94,
      ...(mac ? { type: "panel" } : {}),
    });
    visibility = new Visibility(bar);
    position(94);
    if (process.platform === "win32")
      setInterval(() => {
        if (!bar.isFocused()) previous = driver.active();
      }, 200).unref();
    const toggle = () => {
      if (bar.isFocused()) {
        stop();
        bar.hide();
      } else show();
    };
    shortcut = globalShortcut.register("Control+Space", toggle)
      ? "Ctrl + Space"
      : globalShortcut.register("Alt+Space", toggle)
        ? "Alt + Space"
        : "Tray only";
    tray = new Tray(
      nativeImage
        .createFromPath(path.join(__dirname, "../assets/tray.png"))
        .resize({ width: 18, height: 18 }),
    );
    tray.setToolTip("Opensky");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Show Opensky", click: show },
        { label: "Stop", click: () => stop() },
        { label: "Quit Opensky", click: () => app.quit() },
      ]),
    );
    tray.on("click", show);
    app.on("activate", show);
    app.on("second-instance", async (_, argv) => {
      const talk = argv.includes("--talk");
      if (argv.includes("--stop") || (talk && (voice || busy))) {
        stop();
        bar.hide();
        return;
      }
      const token = epoch;
      await show();
      if (talk && token === epoch) ui("talk");
    });
    screen.on("display-metrics-changed", () =>
      position(bar.getBounds().height),
    );
    bar.once("ready-to-show", show);
    bar.on("closed", () => {
      disarm();
      clearTimeout(clearMarks);
      live?.close();
      auth?.close();
      app.quit();
    });
  });
app.on("will-quit", () => {
  nativeCapture?.close();
  live?.close();
  auth?.close();
  globalShortcut.unregisterAll();
});
