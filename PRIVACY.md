# Privacy Policy — Simplify & Speak

**Last updated:** 2026-12-08

Simplify & Speak is a client-side Chrome Extension designed for local-first privacy.

## Data Collection & Tracking
- **Zero Analytics or Telemetry:** Simplify & Speak does not collect, log, sell, or transmit usage analytics, browsing history, or personal identifiers to any developer-operated server.

## API Keys & Local Storage
- **Local-Only Credentials:** Any API keys you enter (Microsoft Azure Speech F0, ElevenLabs, or Google Gemini) are stored exclusively on your device in `chrome.storage.local`.
- **Offline Audio Cache:** Synthesized audio chunks and per-response playback positions are stored locally on your device in IndexedDB and `chrome.storage.local` and can be cleared at any time from the Settings page.

## External Network Requests
- When you click **Listen** on an AI response, **only the text of that selected response** is sent directly from your browser to the TTS/AI provider you explicitly configured:
  - `https://*.tts.speech.microsoft.com/*` (if Azure Neural is selected)
  - `https://api.elevenlabs.io/*` (if ElevenLabs is selected)
  - `https://generativelanguage.googleapis.com/*` (if Gemini-TTS or Gemini Simplify mode is used)
- When using **Browser Native Speech**, no response text leaves your device.
