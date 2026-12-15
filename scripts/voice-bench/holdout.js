const { holdout, screen } = require("./tasks");
const { speech, transcribe } = require("./speech");
const { listen, vision, decision } = require("./probe");
async function check(key, font) {
  for (const task of holdout) {
    const image = screen(task.id, font);
    const pcm = await speech(task, key);
    for (const model of ["gpt-live-1.1", "gpt-4o-mini-transcribe"]) {
      let request;
      const begin = (text) => {
        request = vision(key, "gpt-6-luna/guided", text, image).catch(
          () => null,
        );
      };
      const voice =
        model === "gpt-live-1.1"
          ? await listen(key, pcm, model, image, undefined, begin)
          : await transcribe(key, pcm);
      if (model !== "gpt-live-1.1" && voice.transcript) begin(voice.transcript);
      const result = await request;
      if (request && !result) throw Error("Holdout vision request failed");
      console.log(
        JSON.stringify({
          task: task.id,
          model,
          voice,
          ...(result
            ? decision(task, { ...result, ms: voice.handoffMs + result.ms })
            : { ms: null, pass: false }),
        }),
      );
    }
  }
}
module.exports = { check };
