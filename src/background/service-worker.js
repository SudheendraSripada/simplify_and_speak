// Service worker: playback state manager, N+1/N+2 prefetch coordinator, Simplify mode, and offscreen lifecycle

const OFFSCREEN_URL = "src/offscreen/offscreen.html";
const MAX_SAVED_POSITIONS = 50;
let offscreenCreatePromise = null;
let activeStartToken = 0;

const state = {
  status: "idle", // "idle" | "loading" | "playing" | "paused" | "error"
  tabId: null,
  title: "",
  mode: "as-is",
  responseHash: null,
  rawChunks: [],
  chunks: [],
  currentChunkIndex: 0,
  currentTime: 0,
  duration: 0,
  bufferedChunks: new Set(),
  rate: 1.0,
  providerUsed: "browser",
  isOfflineFallback: false,
  fallbackReason: null,
  error: null
};

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  if (existing.length > 0) return;

  if (!offscreenCreatePromise) {
    offscreenCreatePromise = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ["AUDIO_PLAYBACK"],
        justification: "Persistent background audio playback across browser tabs."
      })
      .finally(() => {
        offscreenCreatePromise = null;
      });
  }
  await offscreenCreatePromise;
}

async function sendToOffscreen(action, payload = {}) {
  await ensureOffscreenDocument();
  try {
    return await chrome.runtime.sendMessage({ target: "offscreen", action, ...payload });
  } catch {
    // Retry once in case Chrome reclaimed an idle offscreen document
    await ensureOffscreenDocument();
    return chrome.runtime.sendMessage({ target: "offscreen", action, ...payload });
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get([
    "ttsProvider",
    "ttsRate",
    "browserVoice",
    "azureKey",
    "azureRegion",
    "azureVoice",
    "elevenLabsKey",
    "elevenLabsVoiceId",
    "elevenLabsModel",
    "geminiKey",
    "geminiVoice",
    "piperVoice"
  ]);
  return {
    ...stored,
    rate: Number(state.rate || stored.ttsRate || 1.0)
  };
}

async function getSavedPosition(responseHash) {
  if (!responseHash) return 0;
  const { playbackPositions = {} } = await chrome.storage.local.get(["playbackPositions"]);
  const entry = playbackPositions[responseHash];
  return Number.isInteger(entry?.chunkIndex) ? entry.chunkIndex : 0;
}

async function savePosition(responseHash, chunkIndex) {
  if (!responseHash) return;
  const { playbackPositions = {} } = await chrome.storage.local.get(["playbackPositions"]);
  playbackPositions[responseHash] = { chunkIndex, updatedAt: Date.now() };

  const keys = Object.keys(playbackPositions);
  if (keys.length > MAX_SAVED_POSITIONS) {
    keys.sort((a, b) => (playbackPositions[a].updatedAt || 0) - (playbackPositions[b].updatedAt || 0));
    for (let i = 0; i < keys.length - MAX_SAVED_POSITIONS; i++) {
      delete playbackPositions[keys[i]];
    }
  }
  await chrome.storage.local.set({ playbackPositions });
}

// Fast local extractive summarizer fallback when Gemini key is absent or offline
function localExtractiveSimplify(text) {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);

  if (sentences.length <= 3) return text;

  const stopWords = new Set([
    "the", "is", "in", "and", "to", "of", "a", "that", "it", "for", "on", "with", "as",
    "this", "was", "at", "by", "an", "be", "from", "or", "are", "your", "you", "we",
    "our", "their", "they", "can", "have", "has", "were", "been", "will", "would"
  ]);

  const freq = {};
  for (const w of text.toLowerCase().match(/\b[a-z]{3,}\b/g) || []) {
    if (!stopWords.has(w)) freq[w] = (freq[w] || 0) + 1;
  }

  const scored = sentences.map((sentence, idx) => {
    const words = sentence.toLowerCase().match(/\b[a-z]{3,}\b/g) || [];
    let score = 0;
    for (const w of words) score += freq[w] || 0;
    score = score / Math.max(5, words.length);
    if (idx === 0) score *= 1.3;
    return { sentence, score, idx };
  });

  const keepCount = Math.max(2, Math.min(5, Math.ceil(sentences.length * 0.45)));
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, keepCount)
    .sort((a, b) => a.idx - b.idx)
    .map((s) => s.sentence)
    .join(" ");
}

function splitScriptIntoChunks(scriptText, responseHash) {
  const sentences = (scriptText || "").split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks = [];
  for (let i = 0; i < sentences.length; i += 2) {
    const text = sentences.slice(i, i + 2).join(" ").trim();
    if (!text) continue;
    const idx = chunks.length;
    chunks.push({
      id: `${responseHash || "sim"}_s_${idx}`,
      index: idx,
      type: "simplified",
      text,
      ssmlPauseMs: 320,
      sourceElementSelector: ""
    });
  }
  return chunks;
}

async function simplifyChunks(chunks, responseHash, geminiKey) {
  const fullText = chunks.map((c) => c.text).join(" ").trim();
  if (!fullText) return chunks;

  let script = "";
  if (geminiKey?.trim()) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey.trim())}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: "Rewrite the following AI response into a concise, conversational spoken script that is easy to listen to. Keep key facts, remove visual formatting references, and output ONLY the spoken script:\n\n" + fullText.slice(0, 12000)
            }]
          }]
        })
      });
      if (res.ok) {
        const data = await res.json();
        script = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      }
    } catch {
      // Fall back to local extractive simplifier
    }
  }

  if (!script) {
    script = localExtractiveSimplify(fullText);
  }
  const simplified = splitScriptIntoChunks(script, responseHash);
  return simplified.length > 0 ? simplified : chunks;
}

function publicState() {
  return {
    status: state.status,
    title: state.title,
    mode: state.mode,
    responseHash: state.responseHash,
    currentChunkIndex: state.currentChunkIndex,
    totalChunks: state.chunks.length,
    currentChunkText: state.chunks[state.currentChunkIndex]?.text || "",
    chunks: state.chunks.map((c, i) => ({ index: i, text: c.text, type: c.type })),
    currentTime: state.currentTime,
    duration: state.duration,
    bufferedChunks: Array.from(state.bufferedChunks).sort((a, b) => a - b),
    rate: state.rate,
    providerUsed: state.providerUsed,
    isOfflineFallback: state.isOfflineFallback,
    fallbackReason: state.fallbackReason,
    error: state.error
  };
}

function sendStateToTab(tabId, snapshot) {
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, { action: "player:state", state: snapshot }).catch(() => {});
}

function broadcastState() {
  const snapshot = publicState();
  if (state.tabId) {
    sendStateToTab(state.tabId, snapshot);
  }
  if (chrome.tabs?.query) {
    chrome.tabs.query({ active: true })
      .then((tabs) => {
        for (const tab of tabs || []) {
          if (tab?.id && tab.id !== state.tabId) {
            sendStateToTab(tab.id, snapshot);
          }
        }
      })
      .catch(() => {});
  }
}

function prefetchAhead(fromIndex, settings) {
  for (const offset of [1, 2]) {
    const idx = fromIndex + offset;
    const chunk = state.chunks[idx];
    if (!chunk || state.bufferedChunks.has(idx)) continue;
    sendToOffscreen("prefetch-chunk", {
      chunkIndex: idx,
      text: chunk.text,
      responseHash: state.responseHash,
      mode: state.mode,
      ssmlPauseMs: chunk.ssmlPauseMs || 0,
      settings
    }).catch(() => {});
  }
}

async function playCurrentChunk() {
  if (state.currentChunkIndex < 0 || state.currentChunkIndex >= state.chunks.length) {
    state.status = "idle";
    state.currentChunkIndex = 0;
    state.currentTime = 0;
    state.duration = 0;
    await savePosition(state.responseHash, 0);
    broadcastState();
    return;
  }

  state.status = "loading";
  state.currentTime = 0;
  state.duration = 0;
  state.error = null;
  await savePosition(state.responseHash, state.currentChunkIndex);
  broadcastState();

  const settings = await loadSettings();
  const chunk = state.chunks[state.currentChunkIndex];

  await sendToOffscreen("play-chunk", {
    chunkIndex: state.currentChunkIndex,
    text: chunk.text,
    responseHash: state.responseHash,
    mode: state.mode,
    ssmlPauseMs: chunk.ssmlPauseMs || 0,
    settings
  });

  prefetchAhead(state.currentChunkIndex, settings);
}

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

if (chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    if (!tabId) return;
    sendStateToTab(tabId, publicState());
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "sw") {
    const matchesResponse = message.responseHash === undefined || message.responseHash === state.responseHash;
    if (!matchesResponse) return false;

    if (message.action === "chunk-started") {
      if (message.chunkIndex === state.currentChunkIndex) {
        state.status = "playing";
        state.providerUsed = message.providerUsed || "browser";
        state.isOfflineFallback = Boolean(message.isOfflineFallback);
        state.fallbackReason = message.fallbackReason || null;
        if (!state.isOfflineFallback && state.providerUsed !== "browser") {
          state.bufferedChunks.add(message.chunkIndex);
        }
        broadcastState();
      }
    } else if (message.action === "chunk-buffered") {
      if (Number.isInteger(message.chunkIndex)) {
        state.bufferedChunks.add(message.chunkIndex);
        broadcastState();
      }
    } else if (message.action === "time-update") {
      if (message.chunkIndex === state.currentChunkIndex) {
        state.currentTime = message.currentTime || 0;
        state.duration = message.duration || 0;
        broadcastState();
      }
    } else if (message.action === "chunk-ended") {
      if (message.chunkIndex === state.currentChunkIndex && state.status !== "idle") {
        if (state.currentChunkIndex + 1 < state.chunks.length) {
          state.currentChunkIndex++;
          playCurrentChunk();
        } else {
          state.status = "idle";
          state.currentChunkIndex = 0;
          state.currentTime = 0;
          state.duration = 0;
          savePosition(state.responseHash, 0);
          broadcastState();
        }
      }
    } else if (message.action === "chunk-error") {
      if (message.chunkIndex === state.currentChunkIndex) {
        state.status = "error";
        state.error = message.error || "Playback error";
        broadcastState();
      }
    }
    return false;
  }

  switch (message?.action) {
    case "player:start": {
      const startToken = ++activeStartToken;
      (async () => {
        const nextResponseHash = message.responseHash || null;
        if (state.responseHash && state.responseHash !== nextResponseHash) {
          await savePosition(state.responseHash, state.currentChunkIndex);
        }
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }

        await sendToOffscreen("stop").catch(() => {});
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }

        const settings = await loadSettings();
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }

        state.tabId = sender.tab?.id || state.tabId;
        state.title = message.title || "AI Response";
        state.mode = message.mode || "as-is";
        state.responseHash = nextResponseHash;
        state.rate = Number(message.rate || settings.ttsRate || 1.0);
        state.bufferedChunks = new Set();
        state.currentTime = 0;
        state.duration = 0;
        state.isOfflineFallback = false;
        state.fallbackReason = null;
        state.error = null;

        let chunks = Array.isArray(message.chunks) ? message.chunks : [];
        state.rawChunks = chunks;
        if (chunks.length === 0) {
          state.status = "idle";
          state.chunks = [];
          state.currentChunkIndex = 0;
          broadcastState();
          sendResponse({ ok: false, error: "No speakable text found" });
          return;
        }

        if (state.mode === "simplify") {
          state.status = "loading";
          state.chunks = chunks;
          state.currentChunkIndex = 0;
          broadcastState();
          chunks = await simplifyChunks(chunks, state.responseHash, settings.geminiKey);
          if (startToken !== activeStartToken) {
            sendResponse({ ok: false, cancelled: true });
            return;
          }
        }

        state.chunks = chunks;
        const savedIdx = message.startIndex !== undefined
          ? Number(message.startIndex)
          : await getSavedPosition(state.responseHash);
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }

        state.currentChunkIndex = Math.max(0, Math.min(savedIdx, chunks.length - 1));
        await playCurrentChunk();
        sendResponse({ ok: true, state: publicState() });
      })();
      return true;
    }

    case "player:pause":
      if (state.status === "playing" || state.status === "loading") {
        state.status = "paused";
        savePosition(state.responseHash, state.currentChunkIndex);
        sendToOffscreen("pause").catch(() => {});
        broadcastState();
      }
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:resume":
      if (state.status === "paused") {
        state.status = "playing";
        sendToOffscreen("resume").catch(() => {});
        broadcastState();
      }
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:stop":
      activeStartToken++;
      state.status = "idle";
      state.currentTime = 0;
      state.duration = 0;
      state.error = null;
      savePosition(state.responseHash, state.currentChunkIndex);
      sendToOffscreen("stop").catch(() => {});
      broadcastState();
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:next":
      if (state.currentChunkIndex + 1 < state.chunks.length) {
        state.currentChunkIndex++;
        playCurrentChunk();
      }
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:prev":
      if (state.currentChunkIndex > 0) {
        state.currentChunkIndex--;
        playCurrentChunk();
      }
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:seek": {
      const targetIdx = Number(message.index);
      if (Number.isInteger(targetIdx) && targetIdx >= 0 && targetIdx < state.chunks.length) {
        state.currentChunkIndex = targetIdx;
        playCurrentChunk();
      }
      sendResponse({ ok: true, state: publicState() });
      return false;
    }

    case "player:set-rate":
      state.rate = Number(message.rate || 1.0);
      chrome.storage.local.set({ ttsRate: state.rate });
      sendToOffscreen("set-rate", { rate: state.rate }).catch(() => {});
      broadcastState();
      sendResponse({ ok: true, state: publicState() });
      return false;

    case "player:set-mode": {
      const nextMode = message.mode === "simplify" ? "simplify" : "as-is";
      if (state.rawChunks.length === 0 || nextMode === state.mode) {
        sendResponse({ ok: true, state: publicState() });
        return false;
      }
      const startToken = ++activeStartToken;
      (async () => {
        await sendToOffscreen("stop").catch(() => {});
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }
        const settings = await loadSettings();
        if (startToken !== activeStartToken) {
          sendResponse({ ok: false, cancelled: true });
          return;
        }
        state.mode = nextMode;
        state.bufferedChunks = new Set();
        state.currentTime = 0;
        state.duration = 0;
        state.error = null;
        if (nextMode === "simplify") {
          state.status = "loading";
          state.currentChunkIndex = 0;
          broadcastState();
          state.chunks = await simplifyChunks(state.rawChunks, state.responseHash, settings.geminiKey);
          if (startToken !== activeStartToken) {
            sendResponse({ ok: false, cancelled: true });
            return;
          }
        } else {
          state.chunks = state.rawChunks;
        }
        state.currentChunkIndex = 0;
        await playCurrentChunk();
        sendResponse({ ok: true, state: publicState() });
      })();
      return true;
    }

    case "player:get-state":
      if (sender.tab?.id) state.tabId = sender.tab.id;
      sendResponse({ state: publicState() });
      return false;

    case "options:open":
      chrome.runtime.openOptionsPage();
      sendResponse({ ok: true });
      return false;

    case "options:get-voices":
      sendToOffscreen("get-voices")
        .then((res) => sendResponse(res || { voices: [] }))
        .catch(() => sendResponse({ voices: [] }));
      return true;

    case "options:cache-stats":
      sendToOffscreen("cache-stats")
        .then((res) => sendResponse(res || { count: 0, totalBytes: 0 }))
        .catch(() => sendResponse({ count: 0, totalBytes: 0 }));
      return true;

    case "options:clear-cache":
      sendToOffscreen("clear-cache")
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;

    default:
      return false;
  }
});
