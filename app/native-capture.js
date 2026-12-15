// One Wayland connection per active session. Only an explicit request acquires pixels.
// Wire format: one output name and its physical mode, then a length-prefixed JPEG.
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

function captureHelper(packaged) {
  if (process.env.OPENSKY_NATIVE_CAPTURE === "0") return;
  const file = packaged
    ? join(process.resourcesPath, "opensky-capture")
    : join(__dirname, "..", "native", "target", "release", "opensky-capture");
  if (existsSync(file)) return new NativeCapture(file);
}

class NativeCapture {
  constructor(file, launch = spawn, timeout = 1200) {
    this.file = file;
    this.launch = launch;
    this.timeout = timeout;
    this.retryAt = 0;
  }

  open() {
    // Exclude provider credentials, and never let a parent-supplied WAYLAND_SOCKET
    // refer to one of the child's stdio descriptors.
    const { WAYLAND_DISPLAY, XDG_RUNTIME_DIR } = process.env;
    const child = this.launch(this.file, [], {
      env: { WAYLAND_DISPLAY, XDG_RUNTIME_DIR },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    const failed = () => {
      if (child === this.child) this.close(true);
    };
    child.on("error", failed);
    child.on("exit", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    child.stdout.on("readable", () => {
      if (child !== this.child) return;
      const pending = this.pending;
      if (!pending) {
        if (child.stdout.readableLength) failed();
        return;
      }
      if (!pending.size) {
        const header = child.stdout.read(4);
        if (!header) return;
        pending.size = header.readUInt32LE();
        if (pending.size < 4 || pending.size > 8 * 1024 * 1024) return failed();
      }
      const jpeg = child.stdout.read(pending.size);
      if (!jpeg) return;
      if (
        jpeg.length !== pending.size ||
        jpeg.readUInt16BE() !== 0xffd8 ||
        jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9 ||
        child.stdout.readableLength
      )
        return failed();
      clearTimeout(this.timer);
      this.pending = null;
      this.timer = setTimeout(() => this.close(), 30000);
      this.timer.unref();
      pending.resolve(jpeg);
    });
  }

  async frame({ name, transform, physicalWidth, physicalHeight }) {
    if (
      this.pending ||
      Date.now() < this.retryAt ||
      transform !== 0 ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(name) ||
      ![physicalWidth, physicalHeight].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      )
    )
      return null;
    clearTimeout(this.timer);
    try {
      if (!this.child) this.open();
      const reply = new Promise((resolve) => {
        this.pending = { resolve };
      });
      this.timer = setTimeout(() => this.close(true), this.timeout);
      this.child.stdin.write(`${name}\t${physicalWidth}\t${physicalHeight}\n`);
      return reply;
    } catch {
      this.close(true);
      return null;
    }
  }

  close(failed = false) {
    clearTimeout(this.timer);
    const child = this.child;
    this.child = null;
    if (failed) this.retryAt = Date.now() + 30000;
    child?.kill();
    this.pending?.resolve(null);
    this.pending = null;
  }
}

module.exports = { captureHelper, NativeCapture };
