const { isLoud, wave } = require("../../app/speech");

async function speech(task, key) {
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      model: "gpt-4o-mini-tts",
      voice: "alloy",
      input: task.speech,
      response_format: "pcm",
    }),
  });
  if (!r.ok) throw Error("Synthetic speech HTTP " + r.status);
  const pcm = Buffer.from(await r.arrayBuffer());
  let end = pcm.length - (pcm.length % 960);
  while (end >= 960 && !isLoud(pcm.subarray(end - 960, end))) end -= 960;
  if (!end || end > 48000 * 12) throw Error("Invalid speech duration");
  return pcm.subarray(0, end);
}

async function transcribe(key, pcm) {
  const start = performance.now();
  const form = new FormData();
  form.append("model", "gpt-4o-mini-transcribe");
  const wav = Buffer.from(wave(pcm).split(",")[1], "base64");
  form.append("file", new Blob([wav], { type: "audio/wav" }), "command.wav");
  const response = await fetch(
    "https://api.openai.com/v1/audio/transcriptions",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: form,
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) throw Error("Transcription HTTP " + response.status);
  const { text, usage } = await response.json();
  return {
    transcript: text,
    usage,
    handoffMs: Math.round(performance.now() - start),
  };
}
module.exports = { speech, transcribe };
