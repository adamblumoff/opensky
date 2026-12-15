// Cross-packaging needs the destination's optional Koffi dependency too.
const { existsSync, copyFileSync } = require("node:fs");
const { join } = require("node:path");
module.exports = async ({
  appOutDir,
  electronPlatformName,
  arch,
  packager,
}) => {
  const cpu = require("builder-util").Arch[arch];
  const root =
    electronPlatformName === "darwin"
      ? join(
          appOutDir,
          packager.appInfo.productFilename + ".app",
          "Contents",
          "Resources",
        )
      : join(appOutDir, "resources");
  if (
    electronPlatformName === "linux" &&
    process.env.OPENSKY_BUNDLE_CAPTURE === "1"
  ) {
    if (process.platform !== "linux" || cpu !== process.arch)
      throw Error("Build the native helper on the target Linux architecture.");
    copyFileSync(
      join(__dirname, "../native/target/release/opensky-capture"),
      join(root, "opensky-capture"),
    );
  }
  const entries = require("@electron/asar")
    .listPackage(join(root, "app.asar"))
    .map((s) => s.replaceAll("\\", "/"));
  const extra = entries.find(
    (s) => !/^\/(app|assets|node_modules|package\.json)(\/|$)/.test(s),
  );
  if (extra || !entries.includes("/app/main.js"))
    throw Error(
      "Unexpected package contents: " + (extra || "missing app/main.js"),
    );
  for (const file of [
    "/app/label-worker.js",
    "/node_modules/tesseract-wasm/dist/tesseract-core.wasm",
    "/node_modules/tesseract-wasm/dist/tesseract-core-fallback.wasm",
    "/node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
  ]) {
    if (!entries.includes(file))
      throw Error("Missing local label reader file: " + file);
  }
  const name = "koffi-" + electronPlatformName + "-" + cpu;
  if (
    !existsSync(
      join(
        root,
        "app.asar.unpacked",
        "node_modules",
        "@koromix",
        name,
        electronPlatformName + "_" + cpu,
        "koffi.node",
      ),
    )
  )
    throw Error(
      "Missing " +
        name +
        ". Install dependencies on the target platform before packaging.",
    );
};
