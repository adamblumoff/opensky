// Focused Hyprland capture pipeline for frame, crop, and screen-test requests.
// Captures only the specified output and never caches frames.

const MAX_FRAME_DIM = 1440;
const JPEG_QUALITY = 78;
const TEST_TARGET_DIM = 160;
const TEST_MIN_DIM = 16;

function validateOutput(output) {
  if (
    !output ||
    typeof output.name !== "string" ||
    !output.name.length ||
    !Number.isFinite(output.width) ||
    output.width <= 0 ||
    !Number.isFinite(output.height) ||
    output.height <= 0
  )
    throw Error("Invalid Hyprland output.");
}

// Hyprland gives us the logical dimensions and native scale up front.
function frameScale(output) {
  const longest = Math.max(output.width, output.height);
  if (longest * (output.scale ?? 1) <= MAX_FRAME_DIM) return undefined;
  return MAX_FRAME_DIM / longest;
}

function testScale(output) {
  const maxDim = Math.max(output.width, output.height);
  const minDim = Math.min(output.width, output.height);
  if (maxDim <= TEST_TARGET_DIM) return 1;
  const raw = Math.min(
    1,
    Math.max(TEST_TARGET_DIM / maxDim, TEST_MIN_DIM / minDim),
  );
  const rounded = Number(raw.toFixed(4));
  return Math.min(1, rounded > 0 ? rounded : raw);
}

function cropRect(width, height, arg) {
  if (
    !arg ||
    ![arg.x, arg.y, arg.w, arg.h].every((n) => Number.isFinite(n)) ||
    arg.x < 0 ||
    arg.y < 0 ||
    arg.w <= 0 ||
    arg.h <= 0 ||
    arg.x + arg.w > 1000 ||
    arg.y + arg.h > 1000
  )
    throw Error("Invalid crop region.");
  const x = Math.max(
    0,
    Math.min(width - 1, Math.floor((width * arg.x) / 1000)),
  );
  const y = Math.max(
    0,
    Math.min(height - 1, Math.floor((height * arg.y) / 1000)),
  );
  const cropWidth = Math.max(
    1,
    Math.min(width - x, Math.floor((width * arg.w) / 1000)),
  );
  const cropHeight = Math.max(
    1,
    Math.min(height - y, Math.floor((height * arg.h) / 1000)),
  );
  return { x, y, width: cropWidth, height: cropHeight };
}

async function captureImage(driver, nativeImage, output, kind, arg) {
  if (kind !== "frame" && kind !== "crop" && kind !== "test")
    throw Error("Unsupported Hyprland capture kind: " + kind);
  validateOutput(output);
  if (!driver || typeof driver.screenshot !== "function")
    throw Error("Hyprland driver cannot capture screenshots.");
  if (!nativeImage || typeof nativeImage.createFromBuffer !== "function")
    throw Error("nativeImage is required for Hyprland capture.");
  if (kind === "crop") cropRect(1000, 1000, arg);

  const scale =
    kind === "frame"
      ? frameScale(output)
      : kind === "test"
        ? testScale(output)
        : undefined;

  const buffer =
    scale === undefined
      ? await driver.screenshot(output.name)
      : await driver.screenshot(output.name, scale);
  if (!buffer || !buffer.length) throw Error("No screen image from grim.");

  let img = nativeImage.createFromBuffer(buffer);
  if (!img || img.isEmpty()) throw Error("No screen image from grim.");
  const { width, height } = img.getSize();
  if (!width || !height) throw Error("No screen image from grim.");

  if (kind === "test") return true;

  if (kind === "crop") {
    const rect = cropRect(width, height, arg);
    if (
      rect.x === 0 &&
      rect.y === 0 &&
      rect.width === width &&
      rect.height === height
    )
      return img;
    return img.crop(rect);
  }

  if (Math.max(width, height) > MAX_FRAME_DIM) {
    img = img.resize(
      width >= height
        ? { width: MAX_FRAME_DIM, quality: "good" }
        : { height: MAX_FRAME_DIM, quality: "good" },
    );
  }
  return (
    "data:image/jpeg;base64," + img.toJPEG(JPEG_QUALITY).toString("base64")
  );
}

// Never forward a stale frame or let a failed helper retry on a different display.
async function captureModelFrame(driver, nativeImage, output, helper, active) {
  validateOutput(output);
  if (helper) {
    const jpeg = await helper.frame(output);
    if (!active()) return "";
    await driver.monitor(null, output);
    if (!active()) return "";
    if (jpeg) return "data:image/jpeg;base64," + jpeg.toString("base64");
  }
  const image = await captureImage(driver, nativeImage, output, "frame");
  if (!active()) return "";
  await driver.monitor(null, output);
  return active() ? image : "";
}

module.exports = {
  captureModelFrame,
  captureImage,
  frameScale,
  testScale,
  cropRect,
  MAX_FRAME_DIM,
  JPEG_QUALITY,
};
