# Opensky for Hyprland

This fork of [Saad Kamal’s Opensky](https://github.com/saadkamal/opensky) adds a compact voice bar, microphone level feedback and capture on the monitor under the pointer. On Omarchy, use **Super + Alt + O** for the bar, **Super + Alt + V** for voice and **Super + Alt + Esc** to stop. Set up the [desktop tools and shortcuts](docs/linux.md) first.

Choose **Skip for now** to try local commands without connecting an account. Type `screenshot` to copy the current monitor, `record 3` for a three-second WebM, or `label Hello` to check placement. Press **Ctrl + ,** to choose a provider later.

For faster model screenshots, use the [native Rust build](docs/linux.md#native-capture-on-hyprland). For an optional billable check of Astra’s [video understanding tool](https://developers.openai.com/api/docs/guides/tools-video-understanding), inject `OPENAI_API_KEY` into `npm run test:astra-video`. This diagnostic uses a synthetic moving square, limits requests to four and sends at most 16 distinct frame samples. ChatGPT subscription mode continues to use on-demand screenshots.

**Build this fork from source.** The release downloads, screenshots, demos and historical benchmarks below describe upstream Opensky.

---

<p align="center">
  <a href="https://saadkamal.github.io/opensky/"><img src="docs/banner.png" width="100%" alt="Opensky — Your desktop, by voice or text."></a>
</p>

<p align="center">
  <a href="https://github.com/saadkamal/opensky/actions/workflows/ci.yml"><img alt="Build and test" src="https://github.com/saadkamal/opensky/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/saadkamal/opensky/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/saadkamal/opensky?include_prereleases&amp;color=2768ed&amp;label=download"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-1767d6"></a>
  <a href="docs/linux.md"><img alt="Omarchy setup" src="https://img.shields.io/badge/Omarchy-Hyprland-165d74"></a>
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="https://saadkamal.github.io/opensky/#demo">Watch the demo</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#inside-opensky">Screenshots</a> ·
  <a href="#how-fast-is-it">Latency</a> ·
  <a href="https://saadkamal.github.io/opensky/inside-opensky/">Engineering blog</a> ·
  <a href="#choose-a-connection">Models</a> ·
  <a href="#what-does-it-cost">Costs</a> ·
  <a href="docs/linux.md">Omarchy</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

# An open-source alternative to [OpenAI Skydive](https://openai.com/index/meet-skydive/)

**Opensky lets you control your desktop by voice or text on macOS, Windows and Linux.**

Hands covered in flour and the next step of the recipe is off screen? Say **“Scroll down.”** On a video call with an unfamiliar toolbar? Try **“Point to the mute button.”** Opensky can also click, type and open apps.

What caught my eye in [OpenAI’s Skydive demo](https://openai.com/index/meet-skydive/) was the speed. If I can find the button and click it myself before the assistant responds, I’ll just use the mouse. I started Opensky as an experiment to see how close I could get with public APIs.

I built Opensky with **[GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) in Codex**. Astra wrote the app and tests, helped me cut latency and packaged the builds for all three platforms. [You choose the model](#choose-a-connection) when you run it.

## Download

[Opensky 0.6.0](https://github.com/saadkamal/opensky/releases/tag/v0.6.0) · [SHA-256 checksums](https://github.com/saadkamal/opensky/releases/download/v0.6.0/SHA256SUMS) · [Build from source](#build-from-source)

| Desktop | Download | First launch |
| --- | --- | --- |
| macOS · Apple Silicon | [**Mac installer (.dmg)**](https://github.com/saadkamal/opensky/releases/download/v0.6.0/Opensky-0.6.0-mac-arm64.dmg) · [ZIP](https://github.com/saadkamal/opensky/releases/download/v0.6.0/Opensky-0.6.0-mac-arm64.zip) | Open the DMG and drag Opensky to Applications. |
| Windows · x64 | [**Windows installer (.exe)**](https://github.com/saadkamal/opensky/releases/download/v0.6.0/Opensky-0.6.0-win-x64-Setup.exe) · [ZIP](https://github.com/saadkamal/opensky/releases/download/v0.6.0/Opensky-0.6.0-win-x64.zip) | Run Setup. For the ZIP, extract the whole folder and open `Opensky.exe`. |
| Linux · x64 | [Linux tar.gz](https://github.com/saadkamal/opensky/releases/download/v0.6.0/Opensky-0.6.0-linux-x64.tar.gz) | Install the [desktop tools](docs/linux.md), extract the archive and run `./opensky`. |

We signed the Mac and Windows downloads. Apple notarized the Mac app and disk image.

**Using Omarchy?** Follow the [Hyprland guide](docs/linux.md) to float the bar and bind shortcuts to show and stop it. This fork follows the pointer on multi-monitor Hyprland desktops. X11 uses `xdotool`.

## Quick start

To try Opensky without an account or key, choose **Skip for now**, type `label Hello` and press Enter. A label should appear on your screen. [More offline commands ↓](#local-commands)

For voice control or questions about your screen, open **Connection** during setup or in **Settings**.

1. **Pick a model.** Opensky checks your ChatGPT sign-in through Codex. If you’re signed out, you can sign in, use a Google, OpenAI, OpenRouter or Vercel AI Gateway key, or [run a model locally](docs/local.md). For speech, choose a model marked **Voice**.
2. Select **Continue → Check all permissions**. On Mac, allow Accessibility and Screen Recording, then reopen Opensky if prompted. On Windows, Opensky can’t control elevated windows. On Linux, it checks for the required desktop tools. Allow microphone access for voice.
3. Choose **Start listening** or **Use text only**. For a text model, choose **Save changes**. The bar shows your provider and model below the input. Change either in **Settings → Connection**.

Press <kbd>Ctrl</kbd> + <kbd>Space</kbd> or choose **Show Opensky** from the tray. The bar gets out of the way while Opensky works. Check **Preferences** for your shortcut if another app already uses it.

> [!IMPORTANT]
> Use **Stop** in the bar or tray to end the session. **Gemini Live and MiniCPM Live share your mic and screen even when you’re silent.** MiniCPM processes them locally. If you enable **Listen automatically on launch**, sharing starts as soon as you open Opensky. Close private windows and watch each action. [What leaves your computer?](SECURITY.md)

Where global shortcuts work, press <kbd>Esc</kbd> during a task to stop. Press it again within a second to hide the bar. On Hyprland, use the [stop shortcut](packaging/omarchy/opensky.lua) or run `opensky --stop`.

## Inside Opensky

<p align="center">
  <a href="https://saadkamal.github.io/opensky/#demo"><img src="docs/demo/opensky.gif" width="720" alt="Opensky scrolls a pizza recipe and reads the amount of flour from the ingredients list"></a>
</p>

**[Watch the 30-second film with sound](https://saadkamal.github.io/opensky/#demo)** · [All ten commands at 1× speed](https://saadkamal.github.io/opensky/demo/replay.mp4) · [How I made it](demo/README.md)

I used a fictional recipe, a generated voice and real Gemini 4 Live calls. The one-minute replay follows the original timing, including the waits. On this run Opensky took **979 ms** to request the first scroll and **1,237 ms** to point to the oven timer after the voice stopped. The demo uses the current source build.

<table>
<tr><td width="50%"><img src="docs/screenshots/command.png" alt="Light command bar with a typed calendar request and active ChatGPT model"></td><td width="50%"><img src="docs/screenshots/listening.png" alt="Dark listening bar with a calendar answer, waveform and stop control"></td></tr>
<tr><td align="center">Type a request</td><td align="center">Ask out loud</td></tr>
<tr><td><img src="docs/screenshots/connect.png" alt="ChatGPT sign-in detected and voice-capable model selected"></td><td><img src="docs/screenshots/permissions.png" alt="Permissions checklist for desktop control, screen capture and microphone"></td></tr>
<tr><td align="center">Choose your connection and model</td><td align="center">Check permissions before listening</td></tr>
<tr><td><img src="docs/screenshots/gemini.png" alt="Google Gemini Live connection with the model and screen sharing notice"></td><td><img src="docs/screenshots/openrouter.png" alt="OpenRouter API connection and model selector"></td></tr>
<tr><td align="center">Stream with Gemini Live</td><td align="center">Choose an OpenRouter model</td></tr>
<tr><td><img src="docs/screenshots/studio.png" alt="MonstarX Studio with its local Qwen4 model and Whisper ready"></td><td><img src="docs/screenshots/minicpm.png" alt="MiniCPM Live showing the local server and screen sharing notice"></td></tr>
<tr><td align="center">Use a model loaded in Studio</td><td align="center">Ask MiniCPM about your screen offline</td></tr>
</table>

<details>
<summary>See the shortcut, mouse speed and custom instructions</summary>
<p align="center">
  <img width="48%" src="docs/screenshots/preferences.png" alt="Preferences for the shortcut, custom instructions and mouse speed">
</p>
</details>

These screenshots show Opensky on macOS with sample data. Permission checks vary by desktop.

## How fast is it?

**[Where the milliseconds go in Opensky →](https://saadkamal.github.io/opensky/inside-opensky/)** I wrote about how the app decides when it needs a screenshot, why four models seemed to miss the same checkbox and what I learned from testing live audio and video.

I asked Gemini Live to label the background color on a simulated desktop. Halfway through the voice clip, I switched the screen from blue to red. **All eight runs came back red**, four per model.

| Live model | Time to connect | End of speech to first action request |
| --- | ---: | ---: |
| Gemini 4 Live · Google AI Studio | 0.83 s | **1.31 s** |
| Gemini 3.8 Live · OpenRouter | 3.47 s | **1.16 s** |

These are medians from real API calls with generated speech. Setup happens once per session. The second timer starts at the end of the clip and stops when an action is ready, before any click or keystroke. [See all eight runs and try the test yourself](docs/latency.md).

### How fast are local models?

On my M3 Max with 48 GB of memory, “Scroll down” took **369 ms** from the last voiced sound to a scroll request with Whisper warmed up. A repeat run took **309 ms**. Opensky skipped the screenshot both times.

For a harder test, I asked each model to point at seven controls in the [screenshots above](#inside-opensky). The clock starts with an image in memory and stops when Opensky has checked the proposed mark. Every attempt counts, including misses.

| Vision model | Median wait | Points inside the control |
| --- | ---: | ---: |
| Qwen3-VL 2B · Ollama | **1.14 s** | 7/7 |
| Gemma 3 4B · Ollama | 1.58 s | 1/7 |
| Qwen4 35B-A3B · [MonstarX Studio](https://github.com/saadkamal/monstarx-studio) | 1.77 s | 7/7 |
| Qwen3-VL 4B · Ollama | 2.33 s | 7/7 |
| Qwen3-VL 8B · Ollama | 4.94 s | 7/7 |

**MiniCPM Live** answered a different question. I changed the color of a circle while speaking. It named the new color in all six warm trials, with a median wait of **1.31 s** for text. Studio’s Memory Saver reduced the server’s sampled peak from **11.47 to 9.89 GiB** in a separate session. MiniCPM can answer questions on its own. For desktop actions, choose a vision model and Whisper.

[Run locally](docs/local.md) · [How I timed each task and corrected a scoring error](docs/latency.md#local-models) · [Raw results](docs/benchmarks/)

### Does it work like [Skydive](https://learn.chatgpt.com/docs/features/skydive)?

[OpenAI’s Skydive](https://openai.com/index/meet-skydive/) keeps watching and listening while it acts. I couldn’t find a public OpenAI API for the full desktop session. **Gemini Live** lets Opensky keep sending audio and screen updates during actions, but [Google limits video to one frame per second](https://aistudio.google.com/docs/live-api/capabilities#sending-video). A change just after a frame can take nearly a second to show up.

In my tests, the first action arrived after the voice clip ended. [OpenAI’s benchmark](https://openai.com/index/meet-skydive/) times how quickly its app sees new information and clicks. The two tests measure different things.

## Choose a connection

If your screen changes while you talk, I’d start with **Gemini Live**. Already signed in to **ChatGPT** through Codex? Try a voice model on your plan without buying API credits.

| In Settings → Connection | How it works | What you need |
| --- | --- | --- |
| ChatGPT subscription · Codex | Sends a voice clip and screenshot after you pause. | [Codex CLI](https://developers.openai.com/codex/cli/) signed in with ChatGPT. Choose a **Voice** model for speech. |
| Gemini Live · Google AI Studio | Streams audio and screen updates. Defaults to `gemini-4-live`. | [Google Gemini API key](https://aistudio.google.com/apikey) |
| Gemini Live · OpenRouter | Streams to `google/gemini-3.8-live`. | [OpenRouter key](https://openrouter.ai/settings/keys) with realtime access (alpha) |
| OpenAI API · Realtime | Streams audio and sends screenshots as you speak. Defaults to `gpt-realtime-2.1`. | OpenAI API key with Realtime access. Billed separately from ChatGPT. |
| Vercel AI Gateway | Sends text and a screenshot on demand. Defaults to `openai/gpt-5.4-mini`. | [AI Gateway key](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys) and optional [local Whisper](docs/local.md#add-voice-with-whisper) for voice. |
| OpenRouter API | Sends a prompt or voice clip with a screenshot. Defaults to `google/gemini-3.5-flash` when available. | [OpenRouter key](https://openrouter.ai/settings/keys) and a [model](https://openrouter.ai/models) that supports images and tools. Look for **Voice** for audio. |
| Ollama | Local commands and screen questions. Add Whisper for speech. | [Ollama](https://ollama.com/) with `qwen3-vl:2b-instruct` or another installed vision model. |
| [MonstarX Studio](https://github.com/saadkamal/monstarx-studio) | Uses the vision model you’ve loaded in Studio. Add Whisper for speech. | The [local API](docs/local.md#monstarx-studio) on this computer. |
| MiniCPM Live · Experimental | Local audio and a screen image every second. Answers in text. | [Studio’s MiniCPM server](docs/local.md#minicpm-live). No second model or API key. |

<details>
<summary>Signing in, changing models and tuning voice speed</summary>

- **ChatGPT.** Select **Sign in** or run `codex login`. Opensky keeps Codex ready between requests. On supported models such as [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra), choosing **Fast** or **Ultrafast** also shortens the pause that ends a command from 360 to 260 ms. Both can use more of your allowance. If you pause mid-sentence, stick with **Use Codex settings**. A failed request never switches you to API billing.
- **Gemini Live.** Use the mic to start sharing. **Stop** ends both streams. In text-only mode, Opensky sends images on demand. Replies appear as text in the bar.
- **OpenAI Realtime.** Try [GPT-Realtime-2.1 mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) for short commands. Opensky uploads a screenshot when you start speaking and sends a fresh one if the screen has changed by the time you pause. Select a model or enter its ID. A saved choice overrides `OPENSKY_MODEL`.
- **Vercel AI Gateway.** In **Settings → Connection**, choose **Vercel AI Gateway**, paste your gateway key and pick a model. The list shows models that advertise image input and tool calls. You can also enter a custom `provider/model` ID. For voice, start [Whisper](docs/local.md#add-voice-with-whisper) and click **Refresh**. Audio stays on your computer. Vercel and the model provider receive the transcript and screen images when you need the model. This connection requires a [build from source](#build-from-source) while the installers are on v0.6.0.
- **API keys.** Paste your key in Settings or set `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `AI_GATEWAY_API_KEY` or `OPENAI_API_KEY` before launch. Both OpenRouter options share one key. Switching providers turns off automatic listening until you enable it again.
- **Ollama.** Start Ollama, run `ollama pull qwen3-vl:2b-instruct` and select the model in Settings. Opensky connects to `127.0.0.1:11434`. Disable Ollama’s cloud features for offline use.

</details>

## What does it cost?

Opensky is free. Built-in commands and [local models](docs/local.md) have no API fees. ChatGPT uses your Codex allowance.

For paid APIs, I assumed 30 six-second voice commands per hour, one action and a follow-up per command, and a new session every three commands.

| Connection | 1 hour | 5 hours | 8 hours |
| --- | ---: | ---: | ---: |
| OpenAI · GPT-Realtime-2.1 mini | $0.22 | $1.10 | $1.76 |
| OpenAI · GPT-Realtime-2.1 | $1.33 | $6.63 | $10.61 |
| Vercel AI Gateway · GPT-5.4 mini | $0.13 | $0.66 | $1.05 |
| OpenRouter · Gemini 3.5 Flash | $0.30 | $1.52 | $2.43 |
| Gemini Live · 10 min of sharing per hour | $0.63 | $3.15 | $5.04 |
| Gemini Live · 60 min of sharing per hour | $3.08 | $15.39 | $24.63 |

Both Gemini Live estimates cover the same 30 commands. The difference is how long you leave sharing on between requests. [See the rates and adjust the estimate for your own use](docs/costs.md). All amounts are in USD.

## Local commands

Type these directly into the bar to skip the model. If you’re already sharing your screen or mic, press **Stop** first to end that stream.

| Type this | What happens |
| --- | --- |
| `open calculator` · `open files` · `open browser` | Open an app. The available apps depend on your desktop. |
| `scroll down` · `scroll up 400` | Scroll under the pointer. |
| `click` | Click at the pointer. Submit with Enter. |
| `type Hello` | Type `Hello` into the active app. |
| `press primary+a` | Send Command+A on Mac or Ctrl+A on Windows and Linux. |
| `label Look here` | Show a temporary label on the screen. |
| `screenshot` | Copy the screen to the clipboard, replacing its contents. |
| `record 3` | Save a silent WebM in Movies or Videos. Choose 1–15 seconds. |

I ran `label` 20 times on an Apple Silicon Mac with the bar already open. The median was **7.7 ms** and the 95th percentile was **10.1 ms** from submission to the overlay update, before the screen refreshed. Try `npm run smoke` on your machine.

## Build from source

Use Node.js 24 and npm. On Linux, install the [desktop tools](docs/linux.md) first.

```sh
git clone https://github.com/saadkamal/opensky.git
cd opensky
npm ci
npm start
```

| Command | Purpose |
| --- | --- |
| `npm run check` | Check formatting and run the offline tests. |
| `npm run test:gemini` | Time a [Gemini Live request](docs/latency.md#run-it-yourself) with a simulated desktop. API charges may apply. |
| `npm run smoke` | Launch an isolated graphical test with synthetic screen data. |
| `npm run pack` | Build and inspect an unpacked app for this OS. |
| `npm run dist` | Build installers and archives for your platform. |
| `npm run test:local -- ollama` | [Test a local model](docs/latency.md#local-models) on the sample screenshots. |

If you try Opensky on a new desktop, I’d love to hear which shortcuts worked and whether the clicks landed where you expected. [Report a bug](https://github.com/saadkamal/opensky/issues/new?template=bug.yml) or [find your way around the code](CONTRIBUTING.md).

## License

Opensky is an independent project. You can use, change and fork the app under the [MIT license](LICENSE). The desktop drivers, tests and artwork are here too. You don’t need an Opensky account or a private backend. Third-party tools, models and hosted services have their own terms. The [demo credits](demo/README.md#credits) cover the licensed kitchen footage.

Copyright 2026 Saad Kamal and Opensky contributors.
