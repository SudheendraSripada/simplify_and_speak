// Persistent offscreen audio engine: plays cached/synthesized blobs or Web Speech API across tab switches

import { resolveChunkAudio, TTS_PROVIDERS } from "../tts/provider-router.js";
import { clearAudioCache, getCacheStats } from "../tts/audio-cache.js";

const audioEl = new Audio();
let activeObjectUrl = null;
let activePlayToken = 0;
let activeMode = null; // "blob" | "speechSynthesis" | null
let pauseTimer = null;
let lastTimeEmit = 0;

function revokeObjectUrl() {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

function clearPauseTimer() {
  if (pauseTimer) {
    clearTimeout(pauseTimer);
    pauseTimer = null;
  }
}

function stopCurrentPlayback() {
  activePlayToken++;
  activeMode = null;
  clearPauseTimer();

  audioEl.pause();
  audioEl.onended = null;
  audioEl.onerror = null;
  audioEl.ontimeupdate = null;
  audioEl.removeAttribute("src");
  audioEl.load();
  revokeObjectUrl();

  if (typeof speechSynthesis !== "undefined") {
    speechSynthesis.cancel();
  }
}

function notifyWorker(action, payload = {}) {
  chrome.runtime.sendMessage({ target: "sw", action, ...payload }).catch(() => {});
}

function scheduleChunkEnd(token, chunkIndex, pauseMs, responseHash) {
  const delay = Math.min(Math.max(Number(pauseMs) || 0, 0), 700);
  if (delay === 0) {
    notifyWorker("chunk-ended", { chunkIndex, responseHash });
    return;
  }
  pauseTimer = setTimeout(() => {
    if (token !== activePlayToken) return;
    notifyWorker("chunk-ended", { chunkIndex, responseHash });
  }, delay);
}

async function playChunk({ chunkIndex, text, responseHash, mode, ssmlPauseMs, settings }) {
  stopCurrentPlayback();
  const token = activePlayToken;

  const resolved = await resolveChunkAudio({
    text,
    responseHash,
    mode,
    chunkIndex,
    ssmlPauseMs,
    settings
  });
  if (token !== activePlayToken) return;

  notifyWorker("chunk-started", {
    chunkIndex,
    responseHash,
    providerUsed: resolved.providerUsed,
    isOfflineFallback: Boolean(resolved.isOfflineFallback),
    fromCache: Boolean(resolved.fromCache),
    fallbackReason: resolved.fallbackReason || null
  });

  if (resolved.mode === "blob" && resolved.blob) {
    activeMode = "blob";
    activeObjectUrl = URL.createObjectURL(resolved.blob);
    audioEl.src = activeObjectUrl;
    audioEl.playbackRate = Number(settings.rate || 1.0);

    audioEl.ontimeupdate = () => {
      if (token !== activePlayToken) return;
      const now = Date.now();
      if (now - lastTimeEmit < 250) return;
      lastTimeEmit = now;
      notifyWorker("time-update", {
        chunkIndex,
        responseHash,
        currentTime: Number(audioEl.currentTime || 0),
        duration: Number.isFinite(audioEl.duration) ? audioEl.duration : 0
      });
    };

    audioEl.onended = () => {
      if (token !== activePlayToken) return;
      revokeObjectUrl();
      // Azure SSML already includes <break>, so avoid double-pausing
      const extraPause = resolved.providerUsed === TTS_PROVIDERS.AZURE ? 0 : ssmlPauseMs;
      scheduleChunkEnd(token, chunkIndex, extraPause, responseHash);
    };

    audioEl.onerror = () => {
      if (token !== activePlayToken) return;
      revokeObjectUrl();
      notifyWorker("chunk-error", { chunkIndex, responseHash, error: "Audio playback failed" });
    };

    try {
      await audioEl.play();
    } catch (err) {
      if (token === activePlayToken) {
        notifyWorker("chunk-error", { chunkIndex, responseHash, error: err.message });
      }
    }
    return;
  }

  // Browser Web Speech fallback
  activeMode = "speechSynthesis";
  if (typeof speechSynthesis === "undefined") {
    notifyWorker("chunk-error", { chunkIndex, responseHash, error: "Web Speech API unavailable" });
    return;
  }

  const utterance = new SpeechSynthesisUtterance(resolved.text || text);
  utterance.rate = Number(settings.rate || 1.0);

  if (resolved.voice) {
    const voices = speechSynthesis.getVoices();
    const match = voices.find((v) => v.name === resolved.voice);
    if (match) utterance.voice = match;
  }

  utterance.onend = () => {
    if (token !== activePlayToken) return;
    scheduleChunkEnd(token, chunkIndex, ssmlPauseMs, responseHash);
  };

  utterance.onerror = (e) => {
    if (token !== activePlayToken) return;
    if (e.error === "interrupted" || e.error === "canceled") return;
    notifyWorker("chunk-error", { chunkIndex, responseHash, error: e.error || "Speech synthesis error" });
  };

  speechSynthesis.speak(utterance);
}

async function prefetchChunk({ chunkIndex, text, responseHash, mode, ssmlPauseMs, settings }) {
  if (!settings?.ttsProvider || settings.ttsProvider === TTS_PROVIDERS.BROWSER) {
    return { chunkIndex, buffered: false };
  }
  const res = await resolveChunkAudio({
    text,
    responseHash,
    mode,
    chunkIndex,
    ssmlPauseMs,
    settings
  });
  if (res.mode === "blob" && !res.isOfflineFallback) {
    notifyWorker("chunk-buffered", { chunkIndex, responseHash });
    return { chunkIndex, buffered: true };
  }
  return { chunkIndex, buffered: false };
}

function pausePlayback() {
  clearPauseTimer();
  if (activeMode === "blob") {
    audioEl.pause();
  } else if (activeMode === "speechSynthesis" && typeof speechSynthesis !== "undefined") {
    speechSynthesis.pause();
  }
}

function resumePlayback() {
  if (activeMode === "blob") {
    audioEl.play().catch(() => {});
  } else if (activeMode === "speechSynthesis" && typeof speechSynthesis !== "undefined") {
    speechSynthesis.resume();
  }
}

function setPlaybackRate(rate) {
  const numericRate = Number(rate || 1.0);
  if (activeMode === "blob") {
    audioEl.playbackRate = numericRate;
  }
}

function getBrowserVoices() {
  if (typeof speechSynthesis === "undefined") return Promise.resolve([]);
  const existing = speechSynthesis.getVoices();
  if (existing.length > 0) {
    return Promise.resolve(
      existing.map((v) => ({ name: v.name, lang: v.lang, localService: v.localService }))
    );
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      speechSynthesis.removeEventListener?.("voiceschanged", finish);
      const voices = speechSynthesis.getVoices() || [];
      resolve(voices.map((v) => ({ name: v.name, lang: v.lang, localService: v.localService })));
    };
    speechSynthesis.addEventListener?.("voiceschanged", finish);
    setTimeout(finish, 600);
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return false;

  switch (message.action) {
    case "play-chunk":
      playChunk(message);
      sendResponse({ ok: true });
      return false;

    case "prefetch-chunk":
      prefetchChunk(message).catch(() => {});
      sendResponse({ ok: true });
      return false;

    case "pause":
      pausePlayback();
      sendResponse({ ok: true });
      return false;

    case "resume":
      resumePlayback();
      sendResponse({ ok: true });
      return false;

    case "stop":
      stopCurrentPlayback();
      sendResponse({ ok: true });
      return false;

    case "set-rate":
      setPlaybackRate(message.rate);
      sendResponse({ ok: true });
      return false;

    case "get-voices":
      getBrowserVoices().then((voices) => sendResponse({ voices }));
      return true;

    case "cache-stats":
      getCacheStats().then((stats) => sendResponse(stats));
      return true;

    case "clear-cache":
      clearAudioCache().then(() => sendResponse({ ok: true }));
      return true;

    default:
      return false;
  }
});
