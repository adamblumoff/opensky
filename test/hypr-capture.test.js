const { test } = require("node:test");
const assert = require("node:assert/strict");
const { captureImage, frameScale, testScale } = require("../app/hypr-capture");

function mockNativeImage(ops) {
  function makeImage(width, height, tag, empty = false) {
    return {
      width,
      height,
      tag,
      isEmpty: () => empty,
      getSize: () => ({ width, height }),
      crop(rect) {
        ops.push({ op: "crop", rect, from: { width, height } });
        return makeImage(rect.width, rect.height, `${tag}:crop`);
      },
      resize(options) {
        ops.push({ op: "resize", options, from: { width, height } });
        const nextW = options.width
          ? options.width
          : Math.round((width * options.height) / height);
        const nextH = options.height
          ? options.height
          : Math.round((height * options.width) / width);
        return makeImage(nextW, nextH, `${tag}:resize`);
      },
      toJPEG(quality) {
        ops.push({ op: "toJPEG", quality, size: { width, height } });
        return Buffer.from(`jpeg:${tag}:${width}x${height}:q${quality}`);
      },
      toDataURL() {
        throw Error("toDataURL should not be called on Hyprland capture path");
      },
    };
  }
  return {
    createFromBuffer(buf) {
      const text = buf.toString("utf8");
      if (text === "corrupt") return makeImage(0, 0, "corrupt", true);
      const [tag, dims] = text.split(":");
      const [w, h] = dims.split("x").map(Number);
      return makeImage(w, h, tag);
    },
  };
}

function grimBuffer(output, nativeScale, scale, tag = "img") {
  const effective = scale === undefined ? nativeScale : scale;
  const w = Math.max(1, Math.round(output.width * effective));
  const h = Math.max(1, Math.round(output.height * effective));
  return Buffer.from(`${tag}:${w}x${h}`);
}

test("frame scales HiDPI and 1080p/4K outputs in grim to 1440px and skips resize", async () => {
  const cases = [
    // Surface Pro 11 (2880x1920 @ 2x -> 1440x960 logical)
    {
      output: { name: "eDP-1", x: 0, y: 0, width: 1440, height: 960 },
      nativeScale: 2,
      want: [1440, 960],
    },
    // Surface Laptop 7 15" (2496x1664 @ 1.5x -> 1664x1109 logical)
    {
      output: { name: "eDP-1", x: 0, y: 0, width: 1664, height: 1109 },
      nativeScale: 1.5,
      want: [1440, 960],
    },
    // Surface Laptop 7 13.8" (2304x1536 @ 1.5x -> 1536x1024 logical)
    {
      output: { name: "eDP-1", x: 0, y: 0, width: 1536, height: 1024 },
      nativeScale: 1.5,
      want: [1440, 960],
    },
    // Rotated portrait monitor (1800x2400 @ 1.5x -> 1200x1600 logical)
    {
      output: { name: "DP-2", x: 0, y: 0, width: 1200, height: 1600 },
      nativeScale: 1.5,
      want: [1080, 1440],
    },
    // Standard 1080p @ 1x
    {
      output: { name: "HDMI-A-1", x: 0, y: 0, width: 1920, height: 1080 },
      nativeScale: 1,
      want: [1440, 810],
    },
  ];

  for (const c of cases) {
    const ops = [];
    const calls = [];
    const driver = {
      async screenshot(name, scale) {
        calls.push({ name, scale });
        return grimBuffer(c.output, c.nativeScale, scale, "f1");
      },
    };
    const uri = await captureImage(
      driver,
      mockNativeImage(ops),
      { ...c.output, scale: c.nativeScale },
      "frame",
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, c.output.name);
    assert(calls[0].scale > 0 && calls[0].scale <= 1);
    assert.equal(ops.filter((o) => o.op === "resize").length, 0);
    assert.deepEqual(ops, [
      {
        op: "toJPEG",
        quality: 78,
        size: { width: c.want[0], height: c.want[1] },
      },
    ]);
    assert(uri.startsWith("data:image/jpeg;base64,"));
  }
});

test("frame preserves 1440px on HiDPI <1440 logical outputs without upscaling 1x displays", async () => {
  // Surface Laptop 7 13.8" at 2x: 2304x1536 physical -> 1152x768 logical
  const surface = {
    name: "eDP-1",
    x: 0,
    y: 0,
    width: 1152,
    height: 768,
    scale: 2,
  };
  const ops = [];
  const calls = [];
  let seq = 0;
  const driver = {
    async screenshot(name, scale) {
      calls.push({ name, scale });
      return grimBuffer(surface, 2, scale, "s" + ++seq);
    },
  };
  const ni = mockNativeImage(ops);
  const first = await captureImage(driver, ni, surface, "frame");
  const second = await captureImage(driver, ni, surface, "frame");

  assert.deepEqual(
    calls.map((c) => c.scale),
    [1.25, 1.25],
  );
  assert.equal(ops.filter((o) => o.op === "resize").length, 0);
  // Consecutive frames are never cached.
  assert.notEqual(first, second);

  // 1280x720 @ 1x display must never be upscaled.
  const lowDpi = { name: "HDMI-A-1", x: 0, y: 0, width: 1280, height: 720 };
  const lowCalls = [];
  const lowOps = [];
  const lowDriver = {
    async screenshot(name, scale) {
      lowCalls.push({ name, scale });
      return grimBuffer(lowDpi, 1, scale, "l");
    },
  };
  const lowNi = mockNativeImage(lowOps);
  await captureImage(lowDriver, lowNi, lowDpi, "frame");
  await captureImage(lowDriver, lowNi, lowDpi, "frame");
  assert.deepEqual(
    lowCalls.map((c) => c.scale),
    [undefined, undefined],
  );
  assert.equal(lowOps.filter((o) => o.op === "resize").length, 0);

  // Explicit output.scale works on call #1 too.
  assert.equal(frameScale({ ...surface, scale: 2 }), 1.25);
  assert.equal(frameScale({ ...lowDpi, scale: 1 }), undefined);
});

test("crop returns full-res nativeImage directly and avoids redundant full-frame copy", async () => {
  const output = { name: "eDP-1", x: 0, y: 0, width: 1440, height: 960 };
  const ops = [];
  const calls = [];
  const driver = {
    async screenshot(name, scale) {
      calls.push({ name, scale });
      return grimBuffer(output, 2, scale, "full");
    },
  };
  const ni = mockNativeImage(ops);

  const full = await captureImage(driver, ni, output, "crop", {
    x: 0,
    y: 0,
    w: 1000,
    h: 1000,
  });
  assert.equal(calls[0].scale, undefined);
  assert.deepEqual(full.getSize(), { width: 2880, height: 1920 });
  assert.equal(ops.length, 0);

  const partial = await captureImage(driver, ni, output, "crop", {
    x: 250,
    y: 500,
    w: 500,
    h: 250,
  });
  assert.equal(calls[1].scale, undefined);
  assert.deepEqual(partial.getSize(), { width: 1440, height: 480 });
  assert.deepEqual(ops, [
    {
      op: "crop",
      rect: { x: 720, y: 960, width: 1440, height: 480 },
      from: { width: 2880, height: 1920 },
    },
  ]);

  // Invalid crop region rejects before invoking grim.
  await assert.rejects(
    captureImage(driver, ni, output, "crop", { x: 900, y: 0, w: 200, h: 100 }),
    /Invalid crop region/,
  );
  assert.equal(calls.length, 2);
});

test("test captures a small scaled image and validates decodability", async () => {
  const output = { name: "eDP-1", x: 0, y: 0, width: 1440, height: 960 };
  const calls = [];
  const ops = [];
  const driver = {
    async screenshot(name, scale) {
      calls.push({ name, scale });
      return grimBuffer(output, 2, scale, "t");
    },
  };
  const ok = await captureImage(driver, mockNativeImage(ops), output, "test");
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "eDP-1");
  assert.equal(calls[0].scale, testScale(output));
  assert(calls[0].scale > 0 && calls[0].scale <= 0.2);

  await assert.rejects(
    captureImage(
      { screenshot: async () => Buffer.alloc(0) },
      mockNativeImage([]),
      output,
      "test",
    ),
    /No screen image from grim/,
  );
  await assert.rejects(
    captureImage(
      { screenshot: async () => Buffer.from("corrupt") },
      mockNativeImage([]),
      output,
      "test",
    ),
    /No screen image from grim/,
  );
});

test("rejects unsupported kinds and invalid outputs before capturing", async () => {
  let called = false;
  const driver = {
    async screenshot() {
      called = true;
      return Buffer.from("x:100x100");
    },
  };
  const ni = mockNativeImage([]);
  const valid = { name: "eDP-1", x: 0, y: 0, width: 1440, height: 960 };
  await assert.rejects(
    captureImage(driver, ni, valid, "record"),
    /Unsupported Hyprland capture kind/,
  );
  await assert.rejects(
    captureImage(
      driver,
      ni,
      { name: "", x: 0, y: 0, width: 1440, height: 960 },
      "frame",
    ),
    /Invalid Hyprland output/,
  );
  await assert.rejects(
    captureImage(
      driver,
      ni,
      { name: "eDP-1", x: 0, y: 0, width: 0, height: 960 },
      "frame",
    ),
    /Invalid Hyprland output/,
  );
  assert.equal(called, false);
});
