// Opt-in Surface timing check. Reads the pointer's display in memory only.
// Do not require main.js, initialize a provider, or write pixels to disk.
const { app, nativeImage } = require("electron");
const assert = require("node:assert/strict");
const { linux } = require("../app/linux");
const { captureImage, captureModelFrame } = require("../app/hypr-capture");
const { captureHelper } = require("../app/native-capture");

async function measure() {
  const driver = linux();
  assert(driver.hypr, "Run inside a Hyprland session.");
  const helper = captureHelper(false);
  assert(helper, "Build the native helper first.");
  const output = await driver.monitor();
  const referenceStart = performance.now();
  const reference = await captureImage(driver, nativeImage, output, "frame");
  const referenceMs = performance.now() - referenceStart;
  await driver.monitor(null, output);
  try {
    // Using no nativeImage decoder here makes an unexpected fallback fail.
    const start = performance.now();
    const result = await captureModelFrame(
      driver,
      null,
      output,
      helper,
      () => true,
    );
    const nativeMs = performance.now() - start;
    const original = nativeImage.createFromDataURL(reference);
    const image = nativeImage.createFromDataURL(result);
    assert(!image.isEmpty() && !original.isEmpty());
    const { width, height } = image.getSize();
    assert(Math.abs(width - original.getSize().width) <= 1);
    assert(Math.abs(height - original.getSize().height) <= 1);
    assert(Math.max(width, height) <= 1440);
    // Compare coarse color samples in memory. Animated content can change.
    const pixels = (img) =>
      img.resize({ width: 32, height: 18, quality: "best" }).toBitmap();
    const a = pixels(original),
      b = pixels(image);
    const difference =
      a.reduce((sum, n, i) => sum + Math.abs(n - b[i]), 0) / a.length;
    console.log(
      JSON.stringify({
        output: output.name,
        width,
        height,
        grimMs: Math.round(referenceMs),
        nativeIncludingStartupAndPointerCheckMs: Math.round(nativeMs),
        meanChannelDifference: Number(difference.toFixed(2)),
      }),
    );
  } finally {
    helper.close();
  }
}
app
  .whenReady()
  .then(measure)
  .then(() => app.quit())
  .catch((e) => {
    console.error(e.message);
    app.exit(1);
  });
