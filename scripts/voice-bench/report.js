const fs = require("node:fs");
const path = require("node:path");
const { rates } = require("../costs");
const { backends } = require("./run");
const { tasks } = require("./tasks");

// USD per million tokens on 2026-12-14. All generated output is text.
// Each row is a single API operation. Count shared speech once per candidate.
const responses = {
  "gpt-6-luna": [0.1, 0.5, 0.01],
  "gpt-5.4-nano": [0.2, 1.25, 0.02],
  "gpt-6.1-terra": [1, 5, 0.05],
  "gpt-6.3-astra": [8, 40, 0.4],
};
function cost({ model, backend, seconds, usage: u, tier }) {
  if (model === "gpt-live-1.1/overlap") {
    const multiple = ["fast", "priority"].includes(tier) ? 2 : 1;
    return (
      (seconds * 0.05) / 60 + multiple * cost({ model: "gpt-6-luna", usage: u })
    );
  }
  const id = (backend || model).split("/")[0];
  if (id === "gpt-live-1.1") return (seconds * 0.05) / 60;
  if (id === "gpt-4o-mini-transcribe") {
    const { audio_tokens, text_tokens } = u.input_token_details;
    return (audio_tokens * 3 + text_tokens * 1.25 + u.output_tokens * 5) / 1e6;
  }
  if (responses[id]) {
    const [input, output, cached] = responses[id];
    const { cached_tokens, cache_write_tokens_details: w } =
      u.input_tokens_details;
    // The base price already includes one input charge per written token.
    const extra =
      0.25 * (w?.ttl_30m_tokens ?? 0) + 1.5 * (w?.ttl_12h_tokens ?? 0);
    return (
      ((u.input_tokens - cached_tokens + extra) * input +
        cached_tokens * cached +
        u.output_tokens * output) /
      1e6
    );
  }
  if (
    ![
      "gpt-realtime-2.1",
      "gpt-realtime-2.1-mini",
      "gpt-realtime-mini",
    ].includes(id)
  )
    throw Error("Unknown model: " + id);
  const r = id === "gpt-realtime-2.1" ? rates.realtime : rates.mini;
  const d = u.input_token_details;
  let price = u.output_tokens * r.output;
  for (const type of ["audio", "text", "image"]) {
    const key = type + "_tokens";
    const cached = d.cached_tokens_details?.[key] ?? 0;
    price += (d[key] - cached) * r[type] + cached * r.cached[type];
  }
  return price / 1e6;
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return (sorted[i] + sorted[sorted.length - 1 - i]) / 2;
}
function summarize(rows) {
  const results = [];
  for (const model of new Set(rows.map((r) => r.model))) {
    for (const backend of backends[model] ?? [undefined]) {
      const decisions = tasks.map(({ id }) => {
        const samples = rows.filter((r) => r.task === id && r.model === model);
        const start = samples.find((r) => !r.backend);
        if (!start) throw Error("Missing " + model + " " + id);
        const end = samples.find((r) => r.backend === backend);
        const skipped =
          backend && (start.handoffMs == null || !start.transcript);
        if (!skipped && !end) throw Error("Missing " + backend + " " + id);
        const usd = cost(start) + (backend && end ? cost(end) : 0);
        if (!Number.isFinite(usd))
          throw Error("Missing usage for " + model + " " + id);
        return {
          id,
          usd,
          pass: !!end?.pass && !skipped,
          ms:
            skipped || end.ms == null
              ? null
              : end.ms + (backend ? start.handoffMs : 0),
        };
      });
      const correct = decisions.filter((d) => d.pass);
      results.push({
        name: [model, backend].filter(Boolean).join(" + "),
        correct: correct.length,
        medianMs: median(correct.map((d) => d.ms)),
        usd100:
          (decisions.reduce((total, d) => total + d.usd, 0) * 100) /
          decisions.length,
        decisions,
      });
    }
  }
  return results.sort(
    (a, b) => b.correct - a.correct || a.medianMs - b.medianMs,
  );
}
function summarizeHoldout(rows) {
  return Array.from(new Set(rows.map((r) => r.model)), (model) => {
    const samples = rows.filter((r) => r.model === model);
    const correct = samples.filter((r) => r.pass);
    const usd = samples.reduce(
      (total, row) =>
        total +
        cost({ model, ...row.voice }) +
        (row.usage ? cost({ model: "gpt-6-luna", usage: row.usage }) : 0),
      0,
    );
    return {
      name: model + " + guided Luna",
      correct: correct.length,
      medianMs: median(correct.map((r) => r.ms)),
      usd100: ((usd * 100) / samples.length).toFixed(3),
      misses: samples
        .filter((r) => !r.pass)
        .map((r) => r.task)
        .join(" "),
    };
  });
}
function read(file) {
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
}
if (require.main === module) {
  const file =
    process.argv[2] ||
    path.join(__dirname, "../../docs/benchmarks/voice.jsonl");
  const rows = read(file);
  if (rows[0].voice) console.table(summarizeHoldout(rows));
  else
    console.table(
      summarize(rows).map(({ name, correct, medianMs, usd100, decisions }) => ({
        name,
        correct,
        medianMs,
        usd100: usd100.toFixed(3),
        misses: decisions
          .filter((d) => !d.pass)
          .map((d) => d.id)
          .join(" "),
      })),
    );
}
module.exports = { summarize, summarizeHoldout, median, cost };
