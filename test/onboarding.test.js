const test = require("node:test");
const assert = require("node:assert/strict");
const {
  saveConfig,
  readKey,
  modelSettings,
  credentials,
  routerModels,
  codexModels,
} = require("../app/providers");
const { permissions } = require("../app/permissions");
const { Visibility } = require("../app/visibility");
const { OpenRouter } = require("../app/openrouter");
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
const sample = {
  provider: "api",
  key: "openai-test",
  preferences: "",
  model: "gpt-realtime",
  autoListen: true,
};
test("provider secrets, overrides and model selections stay independent", () => {
  const a = saveConfig({}, sample, storage, {});
  const b = saveConfig(
    a,
    {
      ...sample,
      provider: "openrouter",
      key: "sk-or-test",
      model: "google/example",
    },
    storage,
    {},
  );
  assert.equal(readKey("api", b, storage, {}), "openai-test");
  assert.equal(
    readKey("openrouter", b, storage, { OPENAI_API_KEY: "other" }),
    "sk-or-test",
  );
  assert.equal(readKey("chatgpt", b, storage, {}), null);
  assert.equal(modelSettings(b).api, "gpt-realtime");
  assert.equal(modelSettings(b).openrouter, "google/example");
  assert(!JSON.stringify(credentials(b, {})).includes("sk-or-test"));
  const c = saveConfig(b, { ...sample, remove: true, key: "" }, storage, {});
  assert.equal(c.autoListen, false);
  assert.equal(readKey("openrouter", c, storage, {}), "sk-or-test");
  assert.equal(readKey("api", c, storage, {}), "");
});
test("block key mixups and insecure key storage", () => {
  assert.throws(
    () => saveConfig({}, { ...sample, key: "sk-or-invalid" }, storage, {}),
    /OpenRouter/,
  );
  assert.throws(
    () => saveConfig({}, { ...sample, provider: "openrouter" }, storage, {}),
    /OpenRouter/,
  );
  assert.throws(
    () =>
      saveConfig(
        {},
        sample,
        { ...storage, getSelectedStorageBackend: () => "basic_text" },
        {},
      ),
    /key store/,
  );
  assert.throws(
    () => saveConfig({}, { ...sample, key: "" }, storage, {}),
    /OpenAI/,
  );
});
test("catalogs prefer voice, require vision, and exclude batch-only or tool-less routes", () => {
  const router = (id) => ({
    id,
    architecture: { input_modalities: ["audio", "image"] },
    supported_parameters: ["tools"],
  });
  assert.deepEqual(
    routerModels([
      router("abc"),
      router("abc:batch"),
      { ...router("bad"), supported_parameters: [] },
    ]),
    [{ id: "abc", audio: true }],
  );
  const list = codexModels([
    { model: "a", inputModalities: ["image"], isDefault: true },
    { model: "b", inputModalities: ["audio", "image"] },
    { model: "c", inputModalities: ["text"] },
  ]);
  assert.deepEqual(
    list.map((m) => m.id),
    ["b", "a"],
  );
});
test("permission checks represent the active OS and missing Omarchy tools", () => {
  const mac = permissions("darwin", {
    isTrustedAccessibilityClient: () => false,
    getMediaAccessStatus: (k) => (k === "screen" ? "granted" : "denied"),
  });
  assert.deepEqual(
    [mac.input, mac.screen, mac.mic],
    ["allow", "ready", "allow"],
  );
  const win = permissions("win32");
  assert.deepEqual([win.input, win.screen, win.mic], ["ready", "test", "test"]);
  assert.match(
    permissions("linux", null, true, {}, (bin) => bin !== "wlrctl").detail,
    /wlrctl/,
  );
  assert.equal(
    permissions(
      "linux",
      null,
      false,
      { WAYLAND_DISPLAY: "wayland-1" },
      () => true,
    ).input,
    "help",
  );
});
test("a covered target parks the bar once and restores it without taking focus", () => {
  let visible = true,
    restored = 0;
  const bar = {
    getBounds: () => ({ x: 10, y: 10, width: 100, height: 40 }),
    isFocused: () => false,
    isVisible: () => visible,
    hide: () => (visible = false),
    showInactive: () => {
      visible = true;
      restored++;
    },
    isDestroyed: () => false,
  };
  const v = new Visibility(bar);
  assert(!v.park({ x: 110, y: 10 }));
  assert(v.park({ x: 10, y: 10 }));
  assert(!visible);
  assert(!v.park());
  v.restore();
  v.restore();
  assert.equal(restored, 1);
  visible = false;
  v.park();
  v.restore();
  assert(!visible);
});
test("a focused bar can be hidden for a Hyprland capture", () => {
  let visible = true;
  const visibility = new Visibility({
    isVisible: () => visible,
    isFocused: () => true,
    isDestroyed: () => false,
    hide: () => (visible = false),
    showInactive: () => (visible = true),
  });
  assert(!visibility.park());
  assert(visibility.park(null, true));
  assert(!visible);
  visibility.restore();
  assert(visible);
});
test("OpenRouter voice, vision, action feedback and text use the selected model", async () => {
  const calls = [],
    events = [];
  const mock = async (url, options) => {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer demo");
    const body = JSON.parse(options.body);
    calls.push(body);
    const message =
      calls.length === 1
        ? {
            role: "assistant",
            tool_calls: [
              {
                id: "test",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    steps: [{ action: "scroll", dy: 50 }],
                  }),
                },
              },
            ],
          }
        : { role: "assistant", content: "Finished" };
    return { ok: true, json: async () => ({ choices: [{ message }] }) };
  };
  const bot = new OpenRouter(
    "demo",
    {
      model: "vision",
      preferences: "",
      audioEnabled: true,
      frame: async () => "data:image/jpeg;base64,AA==",
      act: async (steps) => {
        events.push(steps);
      },
      done: (t) => events.push(t),
      error: assert.fail,
      status() {},
      arm() {},
    },
    mock,
  );
  await bot.voiceReady();
  await bot.ask(null, "data:audio/wav;base64,AAA=");
  assert.equal(calls[0].model, "vision");
  assert.equal(calls[0].messages.at(-1).content[0].input_audio.data, "AAA=");
  assert.equal(calls[0].messages.at(-1).content[1].type, "image_url");
  assert.equal(calls[1].messages.at(-2).tool_call_id, "test");
  assert.deepEqual(events, [[{ action: "scroll", dy: 50 }], "Finished"]);
  assert(!JSON.stringify(bot.history).includes("base64"));
});
test("voice preparation overlaps the pause without submitting partial speech", () => {
  const { Speech } = require("../app/speech");
  const events = [];
  const speech = new Speech(
    () => events.push("start"),
    () => events.push("submit"),
    () => events.push("prepare"),
  );
  const push = (count, level) => {
    for (let i = 0; i < count; i++) speech.push(Buffer.alloc(960, level));
  };
  push(12, 40);
  push(11, 0);
  assert.deepEqual(events, ["start", "prepare"]);
  push(5, 40);
  push(17, 0);
  assert(!events.includes("submit"));
  push(1, 0);
  assert.equal(events.at(-1), "submit");
});
