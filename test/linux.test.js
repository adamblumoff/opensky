const { test } = require("node:test");
const assert = require("node:assert/strict");
const { linux, chord } = require("../app/linux");
const hypr = {
  HYPRLAND_INSTANCE_SIGNATURE: "test",
  WAYLAND_DISPLAY: "wayland-1",
};
test("map a rotated, fractional-scale Hyprland monitor to logical coordinates", async () => {
  const output = {
    name: "DP-2",
    x: 12,
    y: 34,
    width: 2400,
    height: 1800,
    scale: 1.5,
    transform: 1,
  };
  const driver = linux(hypr, async () => JSON.stringify([output]));
  assert.deepEqual(await driver.monitor({ x: 12, y: 34 }), {
    scale: 1.5,
    name: "DP-2",
    x: 12,
    y: 34,
    physicalWidth: 2400,
    physicalHeight: 1800,
    transform: 1,
    width: 1200,
    height: 1600,
  });
});

test("only capture the output under the pointer and reject stale coordinates", async () => {
  const right = {
    name: "DP-1",
    x: 0,
    y: 0,
    width: 2560,
    height: 1440,
    scale: 1,
    focused: true,
  };
  const left = { ...right, name: "DP-3", x: -2560, focused: false };
  let point = { x: -1, y: 0 };
  const calls = [];
  const driver = linux(hypr, async (bin, args) => {
    if (bin === "grim") return calls.push(args);
    if (args[1] === "monitors") return JSON.stringify([right, left]);
    if (args[1] === "cursorpos") return JSON.stringify(point);
    if (args[1] === "activewindow")
      return JSON.stringify({ at: [10, 20], size: [500, 500], pid: 2 });
    throw Error("Unexpected call");
  });
  const out = await driver.monitor();
  assert.equal(out.name, left.name);
  await driver.screenshot(out.name, 0.5);
  assert.deepEqual(calls, [
    ["-o", "DP-3", "-t", "png", "-l", "1", "-s", "0.5", "-"],
  ]);
  await assert.rejects(driver.checkKeyboard(out), /Focus a window/);
  point = { x: 0, y: 0 };
  await assert.rejects(driver.monitor(null, out), /Display changed/);
  await assert.rejects(driver.videoFrame(out), /Display changed/);
  assert.equal(calls.length, 1);
  const now = await driver.monitor();
  assert.equal(now.name, right.name);
  await driver.checkKeyboard(now);
  right.x = -10;
  await assert.rejects(driver.monitor(null, now), /Display changed/);
  right.dpmsStatus = false;
  await assert.rejects(driver.monitor(), /active display/);
});
test("return focus to the previous visible app on this display", async () => {
  const output = {
    name: "RIGHT",
    id: 1,
    x: 1280,
    y: 0,
    width: 1280,
    height: 720,
    scale: 1,
    activeWorkspace: { id: 2 },
  };
  const sample = {
    monitor: 1,
    workspace: { id: 2 },
    mapped: true,
    focusHistoryID: 3,
    address: "0xabc",
  };
  const windows = [
    { ...sample, monitor: 0, focusHistoryID: 1, address: "0x123" },
    { ...sample, hidden: true, focusHistoryID: 2 },
    sample,
  ];
  const driver = linux(hypr, async (_, args) => {
    if (args[0] === "dispatch") {
      assert.match(args[1], /address:0xabc/);
      return "ok";
    }
    return JSON.stringify(
      { monitors: [output], cursorpos: { x: 1450, y: 100 }, clients: windows }[
        args[1]
      ],
    );
  });
  assert.equal(await driver.release(), true);
  windows.pop();
  assert.equal(await driver.release(), false);
});
test("Hyprland dispatch accepts integer coordinates only and keeps text on stdin", async () => {
  const calls = [];
  const driver = linux(hypr, async (...args) => {
    calls.push(args);
    return "ok";
  });
  await driver.move({ x: -42, y: 55 });
  await driver.type("--help $(id)");
  await driver.press("primary+shift+v");
  await driver.click({}, "left", 2);
  await driver.scroll(-600);
  await assert.rejects(driver.move({ x: "0);", y: 20 }));
  assert.deepEqual(calls, [
    ["hyprctl", ["dispatch", "hl.dsp.cursor.move({ x = -42, y = 55 })"]],
    ["wtype", ["-"], "--help $(id)"],
    [
      "wtype",
      ["-M", "ctrl", "-M", "shift", "-k", "v", "-m", "shift", "-m", "ctrl"],
    ],
    ["wlrctl", ["pointer", "click", "left"]],
    ["wlrctl", ["pointer", "click", "left"]],
    ["wlrctl", ["pointer", "scroll", "-6", "0"]],
  ]);
});
test("X11 uses xdotool, other Wayland compositors never fall through to X11 input", async () => {
  const calls = [];
  const exec = async (...args) => calls.push(args);
  const driver = linux({}, exec);
  await driver.press("alt+tab");
  await driver.type("hello");
  await assert.rejects(
    linux({ WAYLAND_DISPLAY: "wayland-0" }, exec).type("no"),
    /Hyprland/,
  );
  assert.deepEqual(calls, [
    ["xdotool", ["key", "--clearmodifiers", "alt+Tab"]],
    ["xdotool", ["type", "--delay", "0", "--file", "-"], "hello"],
  ]);
  for (const name of ["ctrl+--help", "__proto__", "a+b", "alt+"])
    assert.throws(() => chord(name));
});
