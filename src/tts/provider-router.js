// Hybrid Voice Provider Router: Azure F0, BYOK ElevenLabs & Gemini-TTS, Piper WASM offline, and Browser fallback

import { buildCacheKey, getCachedAudio, putCachedAudio } from "./audio-cache.js";

export const TTS_PROVIDERS = {
  AZURE: "azure",
  ELEVENLABS: "elevenlabs",
  GEMINI: "gemini",
  PIPER: "piper",
  BROWSER: "browser"
};

const inFlightRequests = new Map();

function escapeXml(text) {
  return (text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function base64ToUint8Array(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function wrapPcmAsWav(pcmBytes, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const buffer = new ArrayBuffer(44 + pcmBytes.length);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.length, true);

  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Blob([buffer], { type: "audio/wav" });
}

function buildAzureSsml(text, voice, ssmlPauseMs = 0) {
  // Insert subtle pauses at comma/colon boundaries for table columns and natural cadence
  const escaped = escapeXml(text).replace(/,\s+/g, ', <break time="140ms"/>');
  const endBreak = ssmlPauseMs > 0 ? `<break time="${Math.min(ssmlPauseMs, 1000)}ms"/>` : "";
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${escapeXml(voice)}"><prosody rate="0%" pitch="0%">${escaped}${endBreak}</prosody></voice></speak>`;
}

async function synthesizeAzure(text, options) {
  const key = options.azureKey?.trim();
  const region = (options.azureRegion || "eastus").trim();
  const voice = options.azureVoice || "en-US-AvaMultilingualNeural";
  if (!key) throw new Error("Azure Speech API key is not configured.");

  const ssml = buildAzureSsml(text, voice, options.ssmlPauseMs || 0);
  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "SimplifyAndSpeakChromeExt"
    },
    body: ssml
  });

  if (!res.ok) {
    throw new Error(`Azure TTS error (${res.status})`);
  }
  return res.blob();
}

async function synthesizeElevenLabs(text, options) {
  const key = options.elevenLabsKey?.trim();
  const voiceId = (options.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM").trim();
  if (!key) throw new Error("ElevenLabs API key is not configured.");

  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: "POST",
    headers: {
      "xi-api-key": key,
      "Content-Type": "application/json",
      "Accept": "audio/mpeg"
    },
    body: JSON.stringify({
      text,
      model_id: options.elevenLabsModel || "eleven_turbo_v2_5",
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.75
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`ElevenLabs error (${res.status}): ${errText.slice(0, 120)}`);
  }
  return res.blob();
}

async function synthesizeGeminiTts(text, options) {
  const key = options.geminiKey?.trim();
  const voiceName = options.geminiVoice || "Kore";
  if (!key) throw new Error("Gemini API key is not configured.");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName }
          }
        }
      }
    })
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error?.message || `Gemini TTS error (${res.status})`);
  }

  const data = await res.json();
  const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) throw new Error("Gemini TTS returned empty audio.");

  const bytes = base64ToUint8Array(inline.data);
  const mime = inline.mimeType || "audio/L16;rate=24000";
  if (mime.includes("L16") || mime.includes("pcm")) {
    const rateMatch = mime.match(/rate=(\d+)/);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    return wrapPcmAsWav(bytes, sampleRate);
  }
  return new Blob([bytes], { type: mime });
}

// ponytail: Piper ONNX/WASM (~75MB CPU-only) integration hook; falls back to Web Speech if model not cached
async function synthesizePiperWasm(text, options) {
  if (typeof globalThis.piperSynthesize === "function") {
    const wavBlob = await globalThis.piperSynthesize(text, options.piperVoice || "en_US-lessac-medium");
    if (wavBlob instanceof Blob && wavBlob.size > 0) return wavBlob;
  }
  throw new Error("Piper WASM model not downloaded");
}

export function getSelectedVoiceId(provider, options = {}) {
  switch (provider) {
    case TTS_PROVIDERS.AZURE: return options.azureVoice || "en-US-AvaMultilingualNeural";
    case TTS_PROVIDERS.ELEVENLABS: return options.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM";
    case TTS_PROVIDERS.GEMINI: return options.geminiVoice || "Kore";
    case TTS_PROVIDERS.PIPER: return options.piperVoice || "en_US-lessac-medium";
    default: return options.browserVoice || "default";
  }
}

/**
 * Modular provider interface: synthesize(chunkText, options) -> Promise<Blob | null>
 * Returns an audio Blob for cloud/WASM providers, or null when Browser Web Speech API should be used.
 */
export async function synthesize(chunkText, options = {}) {
  const provider = options.ttsProvider || TTS_PROVIDERS.BROWSER;
  if (provider === TTS_PROVIDERS.BROWSER) return null;
  if (provider === TTS_PROVIDERS.AZURE) return synthesizeAzure(chunkText, options);
  if (provider === TTS_PROVIDERS.ELEVENLABS) return synthesizeElevenLabs(chunkText, options);
  if (provider === TTS_PROVIDERS.GEMINI) return synthesizeGeminiTts(chunkText, options);
  if (provider === TTS_PROVIDERS.PIPER) return synthesizePiperWasm(chunkText, options);
  return null;
}

/**
 * Resolves audio for a chunk using IndexedDB cache first, deduplicated synthesis,
 * and automatic offline fallback (Piper WASM -> Browser Web Speech) on network/quota errors.
 */
export async function resolveChunkAudio({
  text,
  responseHash,
  mode,
  chunkIndex,
  ssmlPauseMs = 0,
  settings = {}
}) {
  const provider = settings.ttsProvider || TTS_PROVIDERS.BROWSER;
  const voiceId = getSelectedVoiceId(provider, settings);
  const rate = Number(settings.rate || 1.0);

  if (provider === TTS_PROVIDERS.BROWSER) {
    return {
      mode: "speechSynthesis",
      providerUsed: TTS_PROVIDERS.BROWSER,
      isOfflineFallback: false,
      fromCache: false,
      voice: settings.browserVoice || "",
      rate,
      text
    };
  }

  const cacheKey = buildCacheKey({ responseHash, mode, chunkIndex, voiceId, provider, text });
  const cached = await getCachedAudio(cacheKey);
  if (cached?.blob) {
    return {
      mode: "blob",
      providerUsed: provider,
      isOfflineFallback: false,
      fromCache: true,
      blob: cached.blob
    };
  }

  try {
    let blob;
    if (inFlightRequests.has(cacheKey)) {
      blob = await inFlightRequests.get(cacheKey);
    } else {
      const reqPromise = synthesize(text, { ...settings, ssmlPauseMs })
        .then(async (resultBlob) => {
          if (resultBlob) await putCachedAudio(cacheKey, resultBlob, resultBlob.type);
          return resultBlob;
        })
        .finally(() => inFlightRequests.delete(cacheKey));

      inFlightRequests.set(cacheKey, reqPromise);
      blob = await reqPromise;
    }

    if (blob) {
      return {
        mode: "blob",
        providerUsed: provider,
        isOfflineFallback: false,
        fromCache: false,
        blob
      };
    }

    return {
      mode: "speechSynthesis",
      providerUsed: TTS_PROVIDERS.BROWSER,
      isOfflineFallback: false,
      fromCache: false,
      voice: settings.browserVoice || "",
      rate,
      text
    };
  } catch (err) {
    // Internet drop or API quota fallback: try Piper WASM first, then instant Web Speech
    if (provider !== TTS_PROVIDERS.PIPER && typeof globalThis.piperSynthesize === "function") {
      try {
        const piperBlob = await synthesizePiperWasm(text, settings);
        return {
          mode: "blob",
          providerUsed: TTS_PROVIDERS.PIPER,
          isOfflineFallback: true,
          fallbackReason: err.message,
          fromCache: false,
          blob: piperBlob
        };
      } catch {
        // Fall through to Web Speech
      }
    }

    return {
      mode: "speechSynthesis",
      providerUsed: TTS_PROVIDERS.BROWSER,
      isOfflineFallback: true,
      fallbackReason: err.message,
      fromCache: false,
      voice: settings.browserVoice || "",
      rate,
      text
    };
  }
}
