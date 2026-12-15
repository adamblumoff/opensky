const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { EventEmitter } = require("node:events");
const { NativeCapture } = require("../app/native-capture");
const { captureModelFrame } = require("../app/hypr-capture");

const output = {
  name: "DP-3",
  width: 1707,
  height: 960,
  scale: 1.5,
  physicalWidth: 2560,
  physicalHeight: 1440,
  transform: 0,
};

function fixture(timeout) {
  const children = [];
  const helper = new NativeCapture(
    "/test/helper",
    (file, args, opts) => {
      assert.equal(file, "/test/helper");
      assert.deepEqual(args, []);
      assert.deepEqual(Object.keys(opts.env), [
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
      ]);
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill() {
          this.killed = true;
        },
      });
      children.push(child);
      return child;
    },
    timeout,
  );
  return { helper, children };
}

function packet(payload) {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(payload.length);
  return Buffer.concat([length, payload]);
}

test("one persistent process reads fragmented JPEGs for the requested physical mode", async () => {
  const { helper, children } = fixture();
  const first = helper.frame(output);
  const [child] = children;
  assert.equal(child.stdin.read().toString(), "DP-3\t2560\t1440\n");
  assert.equal(await helper.frame(output), null);
  const photo = Buffer.alloc(200000, 12);
  photo.writeUInt16BE(0xffd8);
  photo.writeUInt16BE(0xffd9, photo.length - 2);
  const data = packet(photo);
  child.stdout.write(data.subarray(0, 2));
  await new Promise((resolve) => setImmediate(resolve));
  child.stdout.write(data.subarray(2, 5000));
  await new Promise((resolve) => setImmediate(resolve));
  child.stdout.write(data.subarray(5000));
  assert.deepEqual(await first, photo);
  const second = helper.frame({ ...output, name: "DP-1" });
  assert.equal(children.length, 1);
  assert.equal(child.stdin.read().toString(), "DP-1\t2560\t1440\n");
  const next = Buffer.from("ffd8aaffd9", "hex");
  child.stdout.write(packet(next));
  assert.deepEqual(await second, next);
  helper.close();
  assert.equal(child.killed, true);
});

test("skip transformed modes, malformed names and unsafe sizes before spawning", async () => {
  const { helper, children } = fixture();
  for (const change of [
    { transform: 1 },
    { transform: 2 },
    { name: "DP-1\nDP-2" },
    { name: "x\t1" },
    { physicalWidth: 0 },
    { physicalHeight: NaN },
  ]) {
    assert.equal(await helper.frame({ ...output, ...change }), null);
  }
  assert.equal(children.length, 0);
});

test("failed or stalled helpers fall back, with a cooldown and no blocked requests", async () => {
  for (const fail of [
    (child) => child.stdout.write(Buffer.alloc(4)),
    (child) => child.stdout.write(Buffer.alloc(4, 255)),
    (child) => child.stdout.write(packet(Buffer.from("not jpeg"))),
    (child) => child.emit("error", Error("missing")),
    (child) => child.emit("exit", 1),
    () => {},
  ]) {
    const { helper, children } = fixture(50);
    const result = helper.frame(output);
    fail(children[0]);
    assert.equal(await result, null);
    assert.equal(children[0].killed, true);
    assert.equal(await helper.frame(output), null);
    assert.equal(children.length, 1);
  }
});

test("stopping a capture never retries it through grim", async () => {
  const { helper } = fixture();
  let active = true;
  const result = captureModelFrame({}, null, output, helper, () => active);
  active = false;
  helper.close();
  assert.equal(await result, "");
});

test("recheck the pointer before returning native bytes or trying grim", async () => {
  const jpeg = Buffer.from("ffd8aaffd9", "hex");
  let matches = true;
  const driver = {
    async monitor(point, expected) {
      assert.equal(point, null);
      assert.equal(expected, output);
      if (!matches) throw Error("Display changed");
    },
  };
  const capture = (bytes) =>
    captureModelFrame(
      driver,
      null,
      output,
      { frame: async () => bytes },
      () => true,
    );
  assert.equal(
    await capture(jpeg),
    "data:image/jpeg;base64," + jpeg.toString("base64"),
  );
  matches = false;
  await assert.rejects(capture(jpeg), /Display changed/);
  await assert.rejects(capture(null), /Display changed/);
});

test("a native failure retries only the selected output and checks again after grim", async () => {
  const events = [];
  const driver = {
    async monitor(_, expected) {
      assert.equal(expected, output);
      events.push("monitor");
    },
    async screenshot(name) {
      events.push(name);
      return Buffer.from([1]);
    },
  };
  const image = {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 1440, height: 810 }),
      toJPEG: () => Buffer.from("abc"),
    }),
  };
  assert.equal(
    await captureModelFrame(
      driver,
      image,
      output,
      { frame: async () => null },
      () => true,
    ),
    "data:image/jpeg;base64,YWJj",
  );
  assert.deepEqual(events, ["monitor", "DP-3", "monitor"]);
});
