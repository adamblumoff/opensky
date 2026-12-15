# Linux and Omarchy

The Linux build works with **X11** and has experimental support for **Omarchy with Hyprland**. On Hyprland, the pointer selects the display. Opensky can’t control other Wayland desktops yet. Run it as your regular user. Don’t grant root or raw input device access.

## 1. Install the desktop tools

**On Omarchy**, check the [wlrctl AUR package](https://aur.archlinux.org/packages/wlrctl) before installing it. You may already have some of these tools.

```sh
sudo pacman -S --needed grim wtype xorg-xwayland
yay -S --needed wlrctl
```

**On X11**, install `xdotool` instead.

For the tray icon, your desktop needs a status notifier host. To save an API key, unlock Secret Service or KWallet.

## 2. Build this fork

Use Node.js 24 and npm in the repository. Choose the command for your CPU.

```sh
npm ci
npm run dist:linux        # x64
# or
npm run dist:linux:arm64  # ARM64
```

Extract the resulting archive into `~/.local/opt`. Keep the executable, helpers and resources together. Link its `opensky` executable from `~/.local/bin/opensky` and add that directory to the desktop session’s PATH. On a Surface with Chromium GPU startup issues, launch with `opensky --ozone-platform=x11 --disable-gpu`. The Surface package’s `start` script already sets those flags and adds its bundled wlrctl to PATH.

### Native capture on Hyprland

For a native build, install stable Rust, a C linker, pkg-config and the development files for libjpeg-turbo on the target Linux machine. On Arch, the library package is `libjpeg-turbo`. After `npm ci`, run `npm run dist:linux:native` on the same CPU architecture as the destination. The installer includes the helper in the Linux resources directory. For development, use `npm run build:capture` and then `npm start`.

The Rust helper keeps a Wayland connection open between requests, reads a single named output via wlr-screencopy and returns a scaled JPEG. No frames are requested while the helper is idle. It exits on Stop, app exit or 30 seconds of inactivity. The app discards a model frame if the selected display changes during capture. Transformed displays, unavailable helpers and capture failures use grim. Full-resolution clipboard crops, recordings and permission tests still use grim. Set `OPENSKY_NATIVE_CAPTURE=0` before launch to disable the helper.

Run `npm run test:capture` inside an active Hyprland session after building the helper for a one-shot comparison against grim. It reads the pointer’s display locally, logs timing, dimensions and an aggregate color difference, and never contacts a model. Keep the desktop still during the check.

### Multiple monitors

Move the pointer to a display before opening the bar. Screenshots copy that display at full resolution. Model images use at most 1440 pixels on the longer side. An idle live session can follow your pointer to the other monitor, so pause sharing before moving to private content.

Once a command has a target display, crossing to another display can interrupt it. Retry from the desired screen. For keyboard commands, first focus the target app on that screen. A recording stays on its original display and stops if you cross to another one.

## 3. Set up shortcuts on Omarchy

Hyprland can intercept Ctrl + Space and Esc. Run `omarchy menu keybindings --print` to check for conflicts, then copy the [Opensky shortcuts and window rules](../packaging/omarchy/opensky.lua) into `~/.config/hypr/bindings.lua`. These rules use Omarchy’s Lua configuration and keep the bar floating.

| Shortcut | Terminal command | What it does |
| --- | --- | --- |
| Super + Alt + O | `opensky` | Open Opensky or bring the bar back. |
| Super + Alt + V | `opensky --talk` | Start voice after setup, or stop an active session. |
| Super + Alt + Esc | `opensky --stop` | End the session and hide the bar. |

If Opensky is outside your `PATH`, use the absolute path in all three bindings. Try the stop shortcut before asking a model to control your desktop.

## 4. Check your setup

Close private windows and open a blank document. Try these commands in the Opensky bar.

| Type in the bar | What to check |
| --- | --- |
| `label Hello` | A temporary label appears on the desktop. |
| `screenshot` | Paste the captured image into a local image editor. |
| `type Hello` | The word “Hello” appears in the document when focus returns. |
| `scroll down` | Point at a scrollable page and check that it moves. |

If you use display scaling, check that the pointer lands where you expect. **Stop if a click is off target.** On Linux, Opensky can detect pointer movement during a task but can’t reliably detect when you start typing.

## If something doesn’t work

- **The bar or pointer is misplaced.** The bar uses XWayland for positioning. On Hyprland, Opensky reads the display size and cursor position with `hyprctl` and moves the pointer with the Lua dispatcher. See [Omarchy bindings](https://github.com/basecamp/omarchy/blob/master/config/hypr/bindings.lua) and [Hyprland dispatchers](https://wiki.hypr.land/configuring/core/dispatchers/).
- **Typing, clicking or capture fails.** On Hyprland, `wtype` sends keystrokes, `wlrctl` handles clicks and scrolling, and `grim` captures screenshots. On Hyprland, recording uses grim and Electron to write a WebM in your Videos folder at up to 12 frames per second.
- **An app won’t open.** Check the [app mappings](../app/linux.js). For example, `open files` uses `xdg-open`, `open calculator` needs `gnome-calculator` and `open notes` needs Obsidian.
