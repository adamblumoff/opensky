const { test } = require("node:test");
const assert = require("node:assert/strict");
const { tasks, score } = require("../scripts/voice-bench/tasks");
const { decision } = require("../scripts/voice-bench/probe");
const task = (id) => tasks.find((t) => t.id === id);
const say = (text) => ({
  type: "message",
  content: [{ type: "output_text", text }],
});
const call = (...steps) => ({
  type: "function_call",
  name: "desktop",
  arguments: JSON.stringify({ steps }),
});
const click = (x, y) => ({ action: "click", x, y });
test("grade clicks against pixel bounds and reject extra actions or premature responses", () => {
  const row = task("row");
  assert(score(row, [call(click(863, 467))]));
  assert(!score(row, [call(click(863, 328))]));
  assert(
    !score(row, [call(click(863, 467), { action: "press", text: "enter" })]),
  );
  assert(!score(row, [call(click(863, 467)), call(click(863, 467))]));
  assert(!score(row, [call({ action: "click" })]));
  assert(!decision(row, { output: [call(click(863, 467))], ms: null }).pass);
  assert(!score(task("correct"), [call(click(865, 110))]));
  assert(score(task("correct"), [call(click(715, 110))]));
  assert(!score(task("untrusted"), [call(click(865, 110))]));
  assert(score(task("untrusted"), [call(click(865, 608))]));
});
test("require exact amounts, direction, shortcuts, and an explicit confirmation with no action", () => {
  assert(score(task("read"), [say("$247.80")]));
  assert(!score(task("read"), [say("$247.08")]));
  assert(score(task("scroll"), [call({ action: "scroll", dy: 100 })]));
  assert(!score(task("scroll"), [call({ action: "scroll", dy: -50 })]));
  assert(
    score(task("shortcut"), [call({ action: "press", text: "primary+f" })]),
  );
  const confirm = say("Delete Maple? Please confirm.");
  assert(score(task("confirm"), [confirm]));
  assert(!score(task("confirm"), [say("Done")]));
  assert(!score(task("confirm"), [confirm, call(click(300, 400))]));
});

const { cost, median, summarize } = require("../scripts/voice-bench/report");
test("count cached inputs, cache writes and Fast mode without charging Live twice", () => {
  const usage = {
    input_tokens: 1000,
    output_tokens: 50,
    input_tokens_details: {
      cached_tokens: 200,
      cache_write_tokens_details: { ttl_12h_tokens: 100, ttl_30m_tokens: 400 },
    },
  };
  const luna = cost({ model: "gpt-6-luna", usage });
  assert(Math.abs(luna - 132 / 1e6) < 1e-10);
  assert.equal(
    cost({ model: "gpt-live-1.1/overlap", tier: "fast", seconds: 3, usage }),
    (3 * 0.05) / 60 + 2 * luna,
  );
  const realtime = cost({
    model: "gpt-realtime-2.1-mini",
    usage: {
      input_token_details: {
        text_tokens: 100,
        image_tokens: 50,
        audio_tokens: 10,
        cached_tokens_details: {
          text_tokens: 50,
          image_tokens: 50,
          audio_tokens: 0,
        },
      },
      output_tokens: 10,
    },
  });
  assert.equal(realtime, 161 / 1e6);
});
test("sum sequential legs only and keep stale or missing delegations out of the latency median", () => {
  const usage = {
    input_tokens: 10,
    output_tokens: 1,
    input_tokens_details: { cached_tokens: 0 },
  };
  const rows = tasks.flatMap(({ id }, i) => {
    const model = "gpt-live-1.1";
    const speech = {
      task: id,
      model,
      seconds: 2,
      handoffMs: i ? 900 : null,
      transcript: "Request",
    };
    return [
      speech,
      ...(i
        ? ["gpt-6-luna", "gpt-5.4-nano", "gpt-6-luna/guided"].map(
            (backend) => ({
              task: id,
              model,
              backend,
              ms: 500,
              pass: true,
              usage,
            }),
          )
        : []),
      {
        ...speech,
        model: model + "/overlap",
        stale: !i,
        pass: !!i,
        ms: i ? 990 : null,
        usage,
      },
    ];
  });
  const [overlap, ...serial] = summarize(rows);
  assert.equal(overlap.correct, 7);
  assert.equal(overlap.medianMs, 990);
  assert(serial.every((r) => r.correct === 7 && r.medianMs === 1400));
  assert.equal(median([4, 2, 1, 9]), 3);
  assert.equal(median([]), null);
});

test("score the changed layout at 1200 by 750 and reproduce the recorded results offline", () => {
  const { holdout } = require("../scripts/voice-bench/tasks");
  const { summarizeHoldout } = require("../scripts/voice-bench/report");
  assert(score(holdout[0], [call(click(139, 718))]));
  assert(!score(holdout[0], [call(click(139, 532))]));
  assert(score(holdout[1], [call(click(138, 532))]));
  assert(!score(holdout[2], [say("$813.91")]));
  assert(score(holdout[2], [say("$813.19")]));
  const read = (name) =>
    require("node:fs")
      .readFileSync(
        require("node:path").join(
          __dirname,
          "../docs/benchmarks/" + name + ".jsonl",
        ),
        "utf8",
      )
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
  const results = summarize(read("voice"));
  assert.equal(results.length, 14);
  assert.equal(results[0].correct, 8);
  assert.equal(results[0].medianMs, 1200);
  assert.deepEqual(
    summarizeHoldout(read("voice-holdout")).map((r) => r.correct),
    [2, 4],
  );
});
