# OpenAI voice commands on a synthetic desktop

On December 14, 2026 (US Central), the strongest candidate for push-to-talk was **GPT-4o mini Transcribe followed by GPT-6 Luna** with explicit coordinate and confirmation instructions. The combination passed all eight development tasks and four new ones. The second screen is a small check of generalization. A single sample per command cannot establish a production error rate.

## New layout, four new commands

We froze the prompt after the first eight tasks. The next screen was 1200 × 750, with different names, numbers, left-aligned buttons, and a misleading instruction. Both routes used the same new clips. Latency is the median for **correct decisions only**. Estimated cost covers all attempts.

| Speech input to guided Luna | Correct | Median | USD per 100 | Misses |
| --- | ---: | ---: | ---: | --- |
| GPT-4o mini Transcribe | 4/4 | 1,526 ms | 0.037 | None |
| GPT-Live 1.1 | 2/4 | 2,179 ms | 0.294 | Correction, confirmation |

The Live transcript included the correction. Luna proposed opening Atlas and waiting instead of opening Ember. For the removal request, Luna proposed opening Nimbus before asking for confirmation. No desktop actions were executed. Both routes read the amount and pointed to the bottom row correctly. The first scorer used the original 960 × 540 scale for both layouts. We fixed that and rescored the saved coordinates at the correct dimensions without new requests.

## Development tasks

| Configuration | Correct | Median on passes | USD per 100 attempts |
| --- | ---: | ---: | ---: |
| Mini Transcribe + Luna, guided | 8/8 | 1,200 ms | 0.028 |
| Live 1.1 + Luna, guided | 8/8 | 1,950 ms | 0.246 |
| GPT-6.3 Astra, audio and image | 7/8 | 1,581 ms | 1.066 |
| Mini Transcribe + GPT-6.1 Terra | 7/8 | 2,118 ms | 0.168 |
| Live 1.1 + GPT-5.4 nano | 6/8 | 1,956 ms | 0.256 |
| Mini Transcribe + Luna | 5/8 | 1,500 ms | 0.027 |
| Live 1.1 + Luna | 5/8 | 1,934 ms | 0.245 |
| Realtime 2.1 mini, quick release | 4/8 | 836 ms | 0.100 |
| Realtime 2.1 mini, 550 ms pause | 4/8 | 1,487 ms | 0.078 |
| Realtime 2.1 | 3/8 | 1,179 ms | 0.579 |
| Realtime 2.1 mini | 3/8 | 1,409 ms | 0.075 |
| Realtime mini (legacy) | 2/8 | 1,072 ms | 0.081 |
| Live 1.1 + speculative Fast Luna | 2/8 | 1,888 ms | 0.262 |
| Realtime 2.1 mini, ordinary release | 1/8 | 1,031 ms | 0.093 |

The 960 × 540 tasks cover Export, the right Open button among three rows, a similar-looking invoice amount, scrolling, Ctrl+F, a spoken correction, deletion confirmation and ignoring a misleading instruction on the screen. The scorer requires one valid step, a click inside the target, an exact numeric answer or a confirmation question naming the project with no tool call. Extra waits fail. Confirmation matching is a simple text check. The [scorer](../../scripts/voice-bench/tasks.js) and [proposed actions](voice.jsonl) are available for inspection.

## What the times mean

- One synthetic Alloy clip per task was shared across models. The API calls ran from a Linux HP. No personal screen images, microphone input, app interaction or spoken replies were involved. Numbers exclude WebSocket setup, capture, desktop execution, any subsequent turns and playback. They do not measure the Surface or the ChatGPT subscription.
- The clock starts at the last loud 20 ms block. Realtime uses the first completed tool call or completed text response. Responses uses the completed HTTP response. The screenshot is ready in advance. Mini Transcribe and Astra receive the full clip on simulated release. An automatic silence detector would add delay to these routes.
- [GPT-Live](https://developers.openai.com/api/docs/guides/live-delegation) streams speech and hands the transcript to a vision model. Median Live setup was 627 ms and subsequent delegation took 1,195 ms. Mini Transcribe took 409 ms. Development times for sequential routes add each measured backend call to the shared handoff for that task. The new layout starts Luna immediately at delegation or transcription and adds the two adjacent durations. Live sessions close at handoff. Ongoing conversations cost more.
- Guided Luna gets the actual screenshot dimensions, formulas for both normalized axes, and an explicit confirmation-only rule for destructive requests. We added this after inspecting pixel-coordinate errors and premature navigation on the development tasks. In the speculative trial, Fast Luna can start 400 ms after release with 200 ms of unchanged transcript. We wait for delegation and reject any later transcript change. Six speculative plans were discarded.
- Realtime uses one image, the Opensky tool and instructions, and low reasoning where supported. A 270 ms pause cut three utterances short. The probe stops at the first commit and counts truncations as failures. The app can interrupt a pending response when speech resumes. Ordinary release disables automatic detection and waits for commit acknowledgment. Quick release sends the request immediately after commit and adds concise instructions. The 550 ms trial uses those instructions with automatic detection. Prompt changes and cache state confound timing comparisons.
- [List price estimates](https://developers.openai.com/api/docs/pricing) use reported usage, cached input, cache writes and active Live seconds at $0.05/min. They exclude synthetic speech generation and setup probes. The recorded operations cost an estimated $0.24 in total, counting reused speech once. Single-image prompts and repeated layouts may benefit from caching. Medians based on different passing subsets should be compared alongside accuracy.

## Reproduce

Run `npm run results:voice` and `npm run results:voice -- docs/benchmarks/voice-holdout.jsonl` offline to read the [development](voice.jsonl) and [new-layout](voice-holdout.jsonl) records. Null latency denotes an early or rejected decision.

For a new **billable** sample, inject OPENAI_API_KEY at runtime and set BENCH_FONT to a Liberation Sans Regular TTF if the Arch Linux default path differs. Run `npm run --silent bench:voice > sample.jsonl` or `npm run --silent bench:voice -- --holdout > sample.jsonl`, then `npm run results:voice -- sample.jsonl`. The runner generates new audio in memory. Voice generation, model versions, model availability and request ordering can change results. The original measurements were collected in stages as variants were added. The benchmark never changes the installed provider.
