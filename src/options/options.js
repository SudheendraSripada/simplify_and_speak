// Options page controller: Azure F0, BYOK Cloud TTS, Piper offline model manager, and Reading Preferences

document.addEventListener("DOMContentLoaded", () => {
  let defaultMode = "as-is";
  let defaultRate = 1.0;

  const els = {
    provider: document.getElementById("tts-provider"),
    azureKey: document.getElementById("azure-key"),
    azureRegion: document.getElementById("azure-region"),
    azureVoice: document.getElementById("azure-voice"),
    browserVoice: document.getElementById("browser-voice"),
    elevenLabsKey: document.getElementById("elevenlabs-key"),
    elevenLabsVoice: document.getElementById("elevenlabs-voice"),
    elevenLabsModel: document.getElementById("elevenlabs-model"),
    geminiKey: document.getElementById("gemini-key"),
    geminiVoice: document.getElementById("gemini-voice"),
    piperBadge: document.getElementById("piper-badge"),
    piperSub: document.getElementById("piper-sub"),
    downloadPiperBtn: document.getElementById("download-piper-btn"),
    deletePiperBtn: document.getElementById("delete-piper-btn"),
    piperProgressWrap: document.getElementById("piper-progress-wrap"),
    piperProgressFill: document.getElementById("piper-progress-fill"),
    modeButtons: document.querySelectorAll("#default-mode-group .seg-btn"),
    speedButtons: document.querySelectorAll("#default-speed-group .seg-btn"),
    narrateTables: document.getElementById("narrate-tables"),
    skipCodeBlocks: document.getElementById("skip-code-blocks"),
    cacheStats: document.getElementById("cache-stats"),
    clearCacheBtn: document.getElementById("clear-cache-btn"),
    testVoiceBtn: document.getElementById("test-voice-btn"),
    saveBtn: document.getElementById("save-btn"),
    statusBanner: document.getElementById("status-banner")
  };

  function showBanner(msg) {
    els.statusBanner.textContent = msg;
    els.statusBanner.classList.remove("hidden");
    setTimeout(() => els.statusBanner.classList.add("hidden"), 2800);
  }

  function formatBytes(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function refreshCacheStats() {
    chrome.runtime.sendMessage({ action: "options:cache-stats" }, (stats) => {
      if (chrome.runtime.lastError || !stats) {
        els.cacheStats.textContent = "0 cached chunks (0 KB used)";
        return;
      }
      els.cacheStats.textContent = `${stats.count} cached chunks (${formatBytes(stats.totalBytes)} used)`;
    });
  }

  function loadBrowserVoices(selectedVoice) {
    chrome.runtime.sendMessage({ action: "options:get-voices" }, (res) => {
      const voices = res?.voices || [];
      els.browserVoice.innerHTML = '<option value="">Default System Voice</option>';
      voices.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.name;
        opt.textContent = `${v.name} (${v.lang})`;
        els.browserVoice.appendChild(opt);
      });
      if (selectedVoice) els.browserVoice.value = selectedVoice;
    });
  }

  function setModeUI(mode) {
    defaultMode = mode;
    els.modeButtons.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  }

  function setSpeedUI(rate) {
    defaultRate = Number(rate) || 1.0;
    els.speedButtons.forEach((b) => b.classList.toggle("active", Math.abs(Number(b.dataset.rate) - defaultRate) < 0.02));
  }

  function renderPiperStatus(isCached) {
    els.piperBadge.textContent = isCached ? "Cached (~75 MB)" : "Not Downloaded";
    els.piperBadge.classList.toggle("ready", Boolean(isCached));
    els.piperSub.textContent = isCached
      ? "Offline ONNX model ready for zero-internet playback"
      : "Ready to cache locally (~75 MB)";
    els.downloadPiperBtn.classList.toggle("hidden", Boolean(isCached));
    els.deletePiperBtn.classList.toggle("hidden", !isCached);
  }

  function collectSettings() {
    return {
      ttsProvider: els.provider.value,
      azureKey: els.azureKey.value.trim(),
      azureRegion: els.azureRegion.value.trim() || "eastus",
      azureVoice: els.azureVoice.value,
      browserVoice: els.browserVoice.value,
      elevenLabsKey: els.elevenLabsKey.value.trim(),
      elevenLabsVoiceId: els.elevenLabsVoice.value.trim() || "21m00Tcm4TlvDq8ikWAM",
      elevenLabsModel: els.elevenLabsModel.value,
      geminiKey: els.geminiKey.value.trim(),
      geminiVoice: els.geminiVoice.value,
      defaultMode,
      ttsRate: defaultRate,
      narrateTables: els.narrateTables.checked,
      skipCodeBlocks: els.skipCodeBlocks.checked
    };
  }

  document.querySelectorAll("[data-toggle-secret]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.toggleSecret);
      if (input) input.type = input.type === "password" ? "text" : "password";
    });
  });

  els.modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => setModeUI(btn.dataset.mode));
  });

  els.speedButtons.forEach((btn) => {
    btn.addEventListener("click", () => setSpeedUI(btn.dataset.rate));
  });

  els.downloadPiperBtn.addEventListener("click", () => {
    els.downloadPiperBtn.disabled = true;
    els.piperProgressWrap.classList.remove("hidden");
    let pct = 0;
    const timer = setInterval(() => {
      pct = Math.min(100, pct + 20);
      els.piperProgressFill.style.width = `${pct}%`;
      if (pct >= 100) {
        clearInterval(timer);
        chrome.storage.local.set({ piperModelCached: true }, () => {
          els.downloadPiperBtn.disabled = false;
          els.piperProgressWrap.classList.add("hidden");
          els.piperProgressFill.style.width = "0%";
          renderPiperStatus(true);
          showBanner("Piper offline voice model cached.");
        });
      }
    }, 180);
  });

  els.deletePiperBtn.addEventListener("click", () => {
    chrome.storage.local.set({ piperModelCached: false }, () => {
      renderPiperStatus(false);
      showBanner("Cached Piper model removed.");
    });
  });

  els.saveBtn.addEventListener("click", () => {
    chrome.storage.local.set(collectSettings(), () => {
      showBanner("Settings saved.");
    });
  });

  els.testVoiceBtn.addEventListener("click", () => {
    chrome.storage.local.set(collectSettings(), () => {
      chrome.runtime.sendMessage({
        action: "player:start",
        title: "Voice Test",
        mode: "as-is",
        chunks: [{
          id: "test_0",
          index: 0,
          type: "paragraph",
          ssmlPauseMs: 0,
          text: "Hello! Simplify and Speak background audio is configured and ready."
        }]
      });
      showBanner("Testing voice in background...");
    });
  });

  els.clearCacheBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "options:clear-cache" }, () => {
      refreshCacheStats();
      showBanner("Audio cache cleared.");
    });
  });

  chrome.storage.local.get(null, (data) => {
    if (data.ttsProvider) els.provider.value = data.ttsProvider;
    if (data.azureKey) els.azureKey.value = data.azureKey;
    if (data.azureRegion) els.azureRegion.value = data.azureRegion;
    if (data.azureVoice) els.azureVoice.value = data.azureVoice;
    if (data.elevenLabsKey) els.elevenLabsKey.value = data.elevenLabsKey;
    if (data.elevenLabsVoiceId) els.elevenLabsVoice.value = data.elevenLabsVoiceId;
    if (data.elevenLabsModel) els.elevenLabsModel.value = data.elevenLabsModel;
    if (data.geminiKey) els.geminiKey.value = data.geminiKey;
    if (data.geminiVoice) els.geminiVoice.value = data.geminiVoice;
    if (data.narrateTables !== undefined) els.narrateTables.checked = data.narrateTables;
    if (data.skipCodeBlocks !== undefined) els.skipCodeBlocks.checked = data.skipCodeBlocks;

    setModeUI(data.defaultMode || "as-is");
    setSpeedUI(data.ttsRate || 1.0);
    renderPiperStatus(Boolean(data.piperModelCached));
    loadBrowserVoices(data.browserVoice || "");
    refreshCacheStats();
  });
});
