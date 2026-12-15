const fs = require("node:fs");
const { tasks, screen } = require("./tasks");
const { speech, transcribe } = require("./speech");
const { listen, vision, decision } = require("./probe");
const font =
  process.env.BENCH_FONT ||
  "/usr/share/fonts/liberation/LiberationSans-Regular.ttf";
const key = process.env.OPENAI_API_KEY;
const stt = "gpt-4o-mini-transcribe";
const backends = {
  "gpt-live-1.1": ["gpt-6-luna", "gpt-5.4-nano", "gpt-6-luna/guided"],
  [stt]: ["gpt-6-luna", "gpt-6.1-terra", "gpt-6-luna/guided"],
};
async function run(models) {
  if (!key || !fs.existsSync(font))
    throw Error(
      "Requires OPENAI_API_KEY and a Liberation Sans font (BENCH_FONT).",
    );
  if (process.argv.includes("--holdout"))
    return require("./holdout").check(key, font);
  for (const task of tasks) {
    const pcm = await speech(task, key);
    const image = screen(task.id, font);
    for (const name of models) {
      const [model, mode] = name.split("/");
      const data =
        model === stt
          ? await transcribe(key, pcm)
          : model === "gpt-6.3-astra"
            ? await vision(key, model, pcm, image)
            : await listen(key, pcm, model, image, mode);
      const log = (row) =>
        console.log(JSON.stringify({ task: task.id, model: name, ...row }));
      if (mode === "overlap") {
        const { preview, stale, ...voice } = data;
        const plan = await preview;
        if (!plan) throw Error("No speculative plan available");
        const ms =
          stale || voice.handoffMs == null
            ? null
            : Math.max(voice.handoffMs, plan.readyMs);
        log({ ...voice, stale, ...decision(task, { ...plan, ms }) });
        continue;
      }
      if (!backends[model]) {
        log(decision(task, data));
        continue;
      }
      log(data);
      if (data.handoffMs == null || !data.transcript) continue;
      for (const backend of backends[model]) {
        const plan = await vision(key, backend, data.transcript, image);
        log({ backend, ...decision(task, plan) });
      }
    }
  }
}
if (require.main === module) {
  run([
    "gpt-live-1.1",
    "gpt-realtime-2.1-mini",
    "gpt-realtime-2.1",
    "gpt-realtime-mini",
    "gpt-realtime-2.1-mini/release",
    "gpt-6.3-astra",
    "gpt-realtime-2.1-mini/quick",
    "gpt-realtime-2.1-mini/patient",
    stt,
    "gpt-live-1.1/overlap",
  ]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = { backends };
