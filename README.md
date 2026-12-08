# Simplify & Speak

**Simplify & Speak** is a Manifest V3 Google Chrome Extension that turns long **Gemini** and **ChatGPT** responses into natural spoken audio with persistent background playback and offline caching.

---

## Features

- **One-Click Inline Listen Bar**: Automatically injects a Shadow-DOM listen bar next to completed responses on **Gemini** (`gemini.google.com`) and **ChatGPT** (`chatgpt.com`, `chat.openai.com`), waiting until streaming finishes.
- **Smart DOM-to-Speech Parsing**: Cleans markdown and raw URLs, preserves readable link labels, converts multi-row tables into column-labeled spoken rows, replaces code blocks with spoken language cues (e.g., *"There is a Python code block here."*), and groups sentences into chunks with SSML pauses.
- **Persistent Offscreen Audio**: Plays audio inside a Chrome MV3 offscreen document so playback continues uninterrupted when you switch tabs, backed by N+1/N+2 chunk prefetching and saved playback positions.
- **Floating Mini-Player & Transcript Drawer**: Draggable Shadow-DOM player with collapsed pill and expanded card modes, speed controls (`0.75x`–`2.0x`), chunk scrubbing, and an interactive transcript drawer.
- **Hybrid Voice Providers & Offline Cache**: Supports **Azure Neural F0** (recommended), **Browser Native** (`speechSynthesis`), **Offline Neural (Piper WASM)**, **ElevenLabs (BYOK)**, and **Google Gemini-TTS (BYOK)**, with an IndexedDB audio blob cache for instant scrubbing and offline resilience.
- **Simplify Mode**: Condenses long responses using Gemini or a built-in local extractive summarizer fallback when offline or unconfigured.

---

## Local Installation (3 Steps)

1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked** and select this repository's root directory (containing `manifest.json`).

---

## Free Azure Speech F0 Key (500k Neural Characters / Month)

Azure's **Free (F0)** Speech tier includes **500,000 neural characters per month** at no cost:

1. Sign in to the [Azure Portal](https://portal.azure.com/) and search for **Speech services** (under Azure AI services / Cognitive Services).
2. Click **Create**, select a subscription, resource group, and **Region** (for example, `eastus`), and set the **Pricing tier** to **Free F0**.
3. After deployment, open **Keys and Endpoint** on your Speech resource, copy **Key 1** and **Location/Region**, then open the extension's **Options** page and paste them under **Voice Engine Setup**.

---

## Architecture Overview

```text
manifest.json                 # MV3 config (storage, offscreen, activeTab, PNG icons in assets/icons/)
src/
  background/
    service-worker.js         # Playback state manager, N+1/N+2 prefetching, Simplify mode, offscreen lifecycle
  content/
    injector.js               # Gemini & ChatGPT response detector + Shadow-DOM inline Listen bar
    parser.js                 # Smart DOM-to-Speech parser (paragraphs, lists, tables, code blocks, URLs)
    player-ui.js              # Shadow-DOM floating mini-player (pill, expanded card, transcript drawer)
    player-ui.css             # Styles for the Shadow-DOM floating mini-player
  offscreen/
    offscreen.html            # Offscreen document host for persistent audio playback
    offscreen.js              # Offscreen audio engine (blob playback + speechSynthesis fallback)
  options/
    options.html              # Extension settings page
    options.js                # Settings persistence and voice testing logic
    options.css               # Options page styles
  tts/
    provider-router.js        # Hybrid TTS router (Azure F0, ElevenLabs, Gemini-TTS, Piper WASM, Browser)
    audio-cache.js            # IndexedDB audio blob cache (simplify-speak-audio-cache)
test_check.js                 # MV3 manifest, file structure, PNG icon, and parser self-checks
```

---

## Self-Check

Run the built-in validation and parser test suite with Node.js:

```bash
node test_check.js
```
