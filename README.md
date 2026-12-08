<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
    <img src="assets/banner-dark.svg" alt="Simplify & Speak — Human-grade background voice reader for Gemini & ChatGPT" width="100%" />
  </picture>
</p>

<p align="center">
  <strong>Turn long Gemini &amp; ChatGPT responses into natural spoken audio with persistent offscreen playback, smart table/code narration, and offline IndexedDB caching.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest_V3-09C67E?style=flat-square&logo=googlechrome&logoColor=white" alt="Manifest V3" />
  <a href="https://github.com/SudheendraSripada/simplify_and_speak/releases/tag/v2.0.0">
    <img src="https://img.shields.io/badge/Release-v2.0.0-10F5A0?style=flat-square&labelColor=0B0D13" alt="v2.0.0" />
  </a>
  <img src="https://img.shields.io/badge/Works_With-Gemini_%26_ChatGPT-0B0D13?style=flat-square&color=1E293B" alt="Gemini & ChatGPT" />
  <img src="https://img.shields.io/badge/Privacy-Zero_Tracking-09C67E?style=flat-square" alt="Zero Tracking" />
  <img src="https://img.shields.io/badge/Storage-Offline_Caching-0B0D13?style=flat-square&color=1E293B" alt="Offline Caching" />
</p>

<p align="center">
  <a href="https://github.com/SudheendraSripada/simplify_and_speak/releases/tag/v2.0.0"><strong>Download v2.0.0 Release</strong></a>
  &nbsp;·&nbsp;
  <a href="PRIVACY.md">Privacy Policy</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/SudheendraSripada/simplify_and_speak/issues/new?labels=bug">Report Bug</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/SudheendraSripada/simplify_and_speak/issues/new?labels=enhancement">Request Feature</a>
</p>

---

## Why Simplify & Speak?

Built-in AI voice buttons stop when you switch tabs, choke on markdown tables and code blocks, and restart from scratch if your Wi-Fi blips. **Simplify & Speak** fixes all of that locally in your browser.

| Capability | Simplify & Speak | Gemini Built-In Listen | ChatGPT Read Aloud |
| :--- | :---: | :---: | :---: |
| **Wi-Fi drop resume** (IndexedDB chunk cache) | ✅ | ❌ | ❌ |
| **Background tab playback** (MV3 Offscreen Audio) | ✅ | ⚠️ Stops on navigation | ⚠️ Stops on navigation |
| **Sentence scrubber & transcript jump** | ✅ | ❌ | ❌ |
| **Smart table & code-block narration** | ✅ | ❌ Reads raw syntax | ❌ Reads raw syntax |
| **Read As-Is vs. Simplify toggle** | ✅ | ❌ | ❌ |
| **Free Neural Voice (Azure F0 — 500k/mo)** | ✅ | N/A | N/A |

---

## Key Features

- **Sider-Style Inline Listen Bar**: Automatically injects a Shadow-DOM **Listen** bar next to completed responses on **Gemini** (`gemini.google.com`) and **ChatGPT** (`chatgpt.com`, `chat.openai.com`), waiting cleanly until streaming finishes.
- **Smart DOM-to-Speech Parser**: Converts multi-row tables into column-labeled spoken rows, replaces code fences with natural language cues (e.g., *"There is a Python code block here."*), strips raw URLs while keeping readable link labels, and splits sentences with abbreviation-safe boundaries and SSML pauses.
- **Persistent Offscreen Audio**: Runs audio playback inside a Chrome MV3 offscreen document (`offscreen.html`) so narration continues uninterrupted across tab switches, backed by `N+1` / `N+2` chunk prefetching and saved per-response playback positions.
- **IndexedDB Audio Caching**: Stores synthesized audio chunks locally in IndexedDB (`simplify-speak-audio-cache`) for instant scrubbing, zero-latency replay, and resilience against flaky Wi-Fi.
- **Obsidian Dark-Glass Floating Mini-Player**: Draggable Shadow-DOM player with collapsed pill and expanded card modes, `0.75x`–`2.0x` playback speed, chunk scrubbing, an interactive transcript drawer, and a **Read As-Is / Simplify** toggle (using Gemini or a built-in local extractive fallback).

---

## Architecture

```mermaid
flowchart LR
    DOM["Gemini / ChatGPT DOM"] --> Parser["parser.js (Smart DOM-to-Speech)"]
    Parser --> SW["service-worker.js (State & Prefetch)"]
    SW --> Offscreen["offscreen.js (Audio + IndexedDB Cache)"]
    SW --> Router["Hybrid TTS Router (Azure F0 / BYOK / Browser Fallback)"]
    Router --> Offscreen
```

---

## Installation & Quick Start

> [!TIP]
> **Works out of the box** with Browser Native Speech — no API keys required. Add a free **Azure Speech F0** key anytime in Extension Settings for human-grade neural voices (500,000 characters/month free).

<details open>
<summary><strong>1. Install from GitHub Release (v2.0.0) — Recommended</strong></summary>

1. Download **`simplify-and-speak-cws-v2.0.0.zip`** from the [**v2.0.0 Release**](https://github.com/SudheendraSripada/simplify_and_speak/releases/tag/v2.0.0).
2. Unzip the archive to a permanent folder on your computer.
3. Open `chrome://extensions/` in Chrome, enable **Developer mode** (top right), click **Load unpacked**, and select the unzipped folder containing `manifest.json`.

</details>

<details>
<summary><strong>2. Install from Source</strong></summary>

```bash
git clone https://github.com/SudheendraSripada/simplify_and_speak.git
cd simplify_and_speak
node test_check.js
```

1. Open `chrome://extensions/` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the cloned repository root directory.

</details>

<details>
<summary><strong>3. Upgrade to Free Human-Like Voice (Azure Speech F0 — 500k Neural Chars/Month)</strong></summary>

Azure's **Free (F0)** tier provides **500,000 neural characters per month** with **no auto-billing**:

1. Sign in to the [Azure Portal](https://portal.azure.com/) and search for **Speech services**.
2. Click **Create**, choose your subscription, resource group, and **Region** (e.g., `eastus`), and select **Pricing tier: Free F0**.
3. Once deployed, open **Keys and Endpoint**, copy **Key 1** and **Location/Region**.
4. Click the **Simplify & Speak** extension icon (or open **Options**), paste your key and region under **Voice Engine Setup**, and click **Test Voice**.

> [!NOTE]
> **Optional BYOK Engines**: You can also configure **ElevenLabs** or **Google Gemini-TTS** (and Gemini-powered Simplify mode) directly in Extension Settings.

</details>

---

## Project Structure

```text
simplify_and_speak/
├── manifest.json                 # MV3 config (storage, offscreen, host permissions)
├── PRIVACY.md                    # Local-first privacy policy
├── test_check.js                 # Manifest, structure, PNG icon & parser self-checks
├── assets/
│   ├── banner-dark.svg           # Adaptive dark-mode README hero banner
│   ├── banner-light.svg          # Adaptive light-mode README hero banner
│   └── icons/                    # Extension icons (16, 48, 128 px PNG)
└── src/
    ├── background/
    │   └── service-worker.js     # Playback state, N+1/N+2 prefetching, Simplify mode
    ├── content/
    │   ├── injector.js           # Gemini & ChatGPT observer + Shadow-DOM Listen bar
    │   ├── parser.js             # Smart DOM-to-Speech parser (tables, code, URLs)
    │   ├── player-ui.js          # Shadow-DOM floating mini-player & transcript drawer
    │   └── player-ui.css         # Obsidian dark-glass mini-player styles
    ├── offscreen/
    │   ├── offscreen.html        # MV3 offscreen document host
    │   └── offscreen.js          # Persistent audio playback & speechSynthesis fallback
    ├── options/
    │   ├── options.html          # Extension Settings UI
    │   ├── options.js            # Local settings persistence & voice testing
    │   └── options.css           # Settings page styles
    └── tts/
        ├── provider-router.js    # Hybrid TTS router (Azure F0, BYOK, Browser)
        └── audio-cache.js        # IndexedDB audio blob cache
```

---

## Privacy & Security

Simplify & Speak is **local-first by design** with **zero analytics or telemetry**. All API keys are stored exclusively in `chrome.storage.local`, and cached audio chunks stay on your device in IndexedDB. When you click **Listen**, only the selected response text is sent directly from your browser to the TTS/AI provider you configured.

Read the full policy in [**PRIVACY.md**](PRIVACY.md).

---

## Roadmap

### Shipped in v2.0.0
- [x] Sider-style inline **Listen** bar for Gemini & ChatGPT
- [x] Smart DOM-to-Speech parser (row-by-row tables, code-block cues, abbreviation-safe splitting)
- [x] Persistent MV3 offscreen audio across tab switches with `N+1`/`N+2` prefetching
- [x] IndexedDB audio caching & per-response playback resume
- [x] Obsidian dark-glass floating mini-player with transcript drawer & **Read As-Is / Simplify** toggle
- [x] Hybrid TTS router (Azure F0, Browser Native, ElevenLabs BYOK, Gemini-TTS BYOK)

### Planned for v2.1
- [ ] **Piper WASM** offline neural voice integration
- [ ] **Claude** & **Perplexity** response support
- [ ] **Chrome Web Store** public listing
