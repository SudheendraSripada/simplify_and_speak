// Shadow-DOM Floating Mini-Player — Collapsed Pill & Expanded Card with Transcript Drawer

(function (globalScope) {
  if (globalScope.SimplifySpeakPlayerUI) return;

  const SPEED_STEPS = [0.75, 1.0, 1.25, 1.5, 2.0];
  const PROVIDER_LABELS = {
    azure: "Azure Neural",
    piper: "Offline Piper",
    elevenlabs: "ElevenLabs",
    gemini: "Gemini TTS",
    browser: "Browser Speech"
  };

  let shadowRoot = null;
  let els = null;
  let currentState = { status: "idle", totalChunks: 0, currentChunkIndex: 0, rate: 1.0 };
  let transcriptOpen = false;
  let lastTranscriptKey = "";

  function sendSwMessage(payload, callback) {
    try {
      chrome.runtime.sendMessage(payload, (res) => {
        if (chrome.runtime.lastError) return;
        if (callback) callback(res);
      });
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  }

  function enableDrag(handles, panelEl) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    handles.forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        if (e.target.closest("button, input")) return;
        dragging = true;
        const rect = panelEl.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        startLeft = rect.left;
        startTop = rect.top;
        panelEl.style.right = "auto";
        panelEl.style.bottom = "auto";
        panelEl.style.left = `${startLeft}px`;
        panelEl.style.top = `${startTop}px`;
      });
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const nextLeft = Math.max(8, Math.min(window.innerWidth - panelEl.offsetWidth - 8, startLeft + (e.clientX - startX)));
      const nextTop = Math.max(8, Math.min(window.innerHeight - panelEl.offsetHeight - 8, startTop + (e.clientY - startY)));
      panelEl.style.left = `${nextLeft}px`;
      panelEl.style.top = `${nextTop}px`;
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  function togglePlayPause() {
    if (currentState.status === "playing" || currentState.status === "loading") {
      sendSwMessage({ action: "player:pause" });
    } else if (currentState.status === "paused") {
      sendSwMessage({ action: "player:resume" });
    }
  }

  function ensurePlayer() {
    if (shadowRoot) return;

    const host = document.createElement("div");
    host.id = "simplify-speak-player-host";
    shadowRoot = host.attachShadow({ mode: "open" });

    const cssLink = document.createElement("link");
    cssLink.rel = "stylesheet";
    cssLink.href = chrome.runtime.getURL("src/content/player-ui.css");

    const wrapper = document.createElement("div");
    wrapper.className = "ss-player hidden";
    wrapper.innerHTML = `
      <!-- Collapsed Pill View -->
      <div class="ss-pill-row ss-collapsed-only" data-el="pillHandle">
        <div class="ss-wave" data-el="pillWave"><span></span><span></span><span></span><span></span><span></span></div>
        <button class="ss-play-btn compact" data-el="pillPlay" title="Play / Pause">▶</button>
        <div class="ss-pill-progress"><div class="ss-pill-progress-fill" data-el="pillFill"></div></div>
        <button class="ss-icon-btn" data-el="expand" title="Expand Player">↗</button>
      </div>

      <!-- Expanded Card View -->
      <div class="ss-header ss-expanded-only" data-el="header">
        <div class="ss-header-left">
          <div class="ss-wave" data-el="wave"><span></span><span></span><span></span><span></span><span></span></div>
          <span class="ss-provider-badge" data-el="provider">Browser Speech</span>
          <div class="ss-mode-switch" title="Reading Mode">
            <button type="button" class="ss-mode-pill active" data-mode="as-is">As-Is</button>
            <button type="button" class="ss-mode-pill" data-mode="simplify">Simplify</button>
          </div>
        </div>
        <div class="ss-header-actions">
          <button class="ss-icon-btn" data-el="collapse" title="Collapse to Pill">—</button>
          <button class="ss-icon-btn" data-el="stop" title="Stop & Close">✕</button>
        </div>
      </div>

      <div class="ss-preview-box ss-expanded-only">
        <div class="ss-preview-top">
          <div class="ss-preview-text" data-el="preview">Ready to speak</div>
          <button class="ss-transcript-toggle" data-el="transcriptBtn">Lines</button>
        </div>
        <div class="ss-transcript-list hidden" data-el="transcriptList"></div>
      </div>

      <div class="ss-toast hidden ss-expanded-only" data-el="toast"></div>

      <div class="ss-scrubber-wrap ss-expanded-only">
        <div class="ss-track-container">
          <div class="ss-track-bg">
            <div class="ss-track-buffered" data-el="bufferedBar"></div>
            <div class="ss-track-played" data-el="playedBar"></div>
          </div>
          <input class="ss-scrubber" type="range" min="0" max="0" value="0" data-el="scrubber" />
        </div>
        <div class="ss-meta-row">
          <span data-el="counter">0 / 0</span>
          <span data-el="time">0:00 / 0:00</span>
        </div>
      </div>

      <div class="ss-controls ss-expanded-only">
        <div class="ss-transport">
          <button class="ss-btn" data-el="prev" title="Previous Sentence">-1</button>
          <button class="ss-play-btn" data-el="playPause" title="Play / Pause">▶</button>
          <button class="ss-btn" data-el="next" title="Next Sentence">+1</button>
        </div>
        <button class="ss-btn ss-speed-btn" data-el="rate" title="Cycle Playback Speed">1.0x</button>
      </div>

      <div class="ss-upgrade-row ss-expanded-only hidden" data-el="upgradeRow">
        <button type="button" class="ss-upgrade-btn" data-el="addAzure" title="Configure a free Azure Neural voice in Settings">Add Free Azure Voice ↗</button>
      </div>
    `;

    shadowRoot.appendChild(cssLink);
    shadowRoot.appendChild(wrapper);
    document.documentElement.appendChild(host);

    const q = (name) => wrapper.querySelector(`[data-el="${name}"]`);
    els = {
      root: wrapper,
      pillHandle: q("pillHandle"),
      pillWave: q("pillWave"),
      pillPlay: q("pillPlay"),
      pillFill: q("pillFill"),
      expand: q("expand"),
      header: q("header"),
      wave: q("wave"),
      provider: q("provider"),
      collapse: q("collapse"),
      stop: q("stop"),
      preview: q("preview"),
      transcriptBtn: q("transcriptBtn"),
      transcriptList: q("transcriptList"),
      toast: q("toast"),
      bufferedBar: q("bufferedBar"),
      playedBar: q("playedBar"),
      scrubber: q("scrubber"),
      counter: q("counter"),
      time: q("time"),
      prev: q("prev"),
      playPause: q("playPause"),
      next: q("next"),
      rate: q("rate"),
      upgradeRow: q("upgradeRow"),
      addAzure: q("addAzure"),
      modePills: wrapper.querySelectorAll(".ss-mode-pill")
    };

    enableDrag([els.header, els.pillHandle], els.root);

    els.collapse.addEventListener("click", () => els.root.classList.add("collapsed"));
    els.expand.addEventListener("click", () => els.root.classList.remove("collapsed"));
    els.playPause.addEventListener("click", togglePlayPause);
    els.pillPlay.addEventListener("click", togglePlayPause);

    els.prev.addEventListener("click", () => sendSwMessage({ action: "player:prev" }));
    els.next.addEventListener("click", () => sendSwMessage({ action: "player:next" }));
    els.stop.addEventListener("click", () => sendSwMessage({ action: "player:stop" }));

    els.scrubber.addEventListener("change", (e) => {
      sendSwMessage({ action: "player:seek", index: Number(e.target.value) });
    });

    els.rate.addEventListener("click", () => {
      const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - currentState.rate) < 0.05);
      const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
      sendSwMessage({ action: "player:set-rate", rate: nextRate });
    });

    els.modePills.forEach((pill) => {
      pill.addEventListener("click", () => {
        const nextMode = pill.dataset.mode;
        if (nextMode && nextMode !== currentState.mode) {
          sendSwMessage({ action: "player:set-mode", mode: nextMode });
        }
      });
    });

    els.transcriptBtn.addEventListener("click", () => {
      transcriptOpen = !transcriptOpen;
      els.transcriptBtn.classList.toggle("open", transcriptOpen);
      els.transcriptList.classList.toggle("hidden", !transcriptOpen);
    });

    els.addAzure.addEventListener("click", () => {
      sendSwMessage({ action: "options:open" });
    });
  }

  function renderTranscript(chunks, activeIdx, responseHash) {
    if (!Array.isArray(chunks) || chunks.length === 0) return;
    const key = `${responseHash || ""}:${chunks.length}`;
    if (key === lastTranscriptKey && els.transcriptList.children.length === chunks.length) {
      const items = els.transcriptList.children;
      for (let i = 0; i < items.length; i++) {
        items[i].classList.toggle("active", i === activeIdx);
      }
      return;
    }

    lastTranscriptKey = key;
    els.transcriptList.innerHTML = "";
    els.transcriptList.scrollTop = 0;

    chunks.forEach((chunk) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = `ss-transcript-item${chunk.index === activeIdx ? " active" : ""}`;

      const idxSpan = document.createElement("span");
      idxSpan.className = "ss-transcript-idx";
      idxSpan.textContent = String(chunk.index + 1).padStart(2, "0");

      const textSpan = document.createElement("span");
      textSpan.textContent = chunk.text;

      item.appendChild(idxSpan);
      item.appendChild(textSpan);
      item.addEventListener("click", () => {
        sendSwMessage({ action: "player:seek", index: chunk.index });
      });
      els.transcriptList.appendChild(item);
    });
  }

  function renderState(state) {
    if (!state) return;
    currentState = state;

    if (state.status === "idle" || state.totalChunks === 0) {
      if (els) els.root.classList.add("hidden");
      return;
    }

    ensurePlayer();
    els.root.classList.remove("hidden");

    const isSpeaking = state.status === "playing";
    const isActive = state.status === "playing" || state.status === "loading";
    els.wave.classList.toggle("active", isSpeaking);
    els.pillWave.classList.toggle("active", isSpeaking);

    const icon = isActive ? "⏸" : "▶";
    els.playPause.textContent = icon;
    els.pillPlay.textContent = icon;

    els.provider.textContent = PROVIDER_LABELS[state.providerUsed] || state.providerUsed || "Browser Speech";
    const isZeroConfigBrowser = !state.providerUsed || state.providerUsed === "browser";
    els.upgradeRow.classList.toggle("hidden", !isZeroConfigBrowser);

    els.modePills.forEach((p) => p.classList.toggle("active", p.dataset.mode === (state.mode || "as-is")));

    els.preview.textContent = state.currentChunkText || (state.status === "loading" ? "Synthesizing audio..." : "");

    const maxIdx = Math.max(0, state.totalChunks - 1);
    const activeIdx = Math.min(state.currentChunkIndex ?? 0, maxIdx);
    els.scrubber.max = String(maxIdx);
    els.scrubber.value = String(activeIdx);

    const playedPct = state.totalChunks > 1 ? (activeIdx / (state.totalChunks - 1)) * 100 : 100;
    const bufferedCount = Array.isArray(state.bufferedChunks) ? state.bufferedChunks.length : 0;
    const maxBufferedIdx = bufferedCount > 0 ? Math.max(...state.bufferedChunks) : activeIdx;
    const bufferedPct = state.totalChunks > 1 ? (Math.min(maxBufferedIdx, maxIdx) / (state.totalChunks - 1)) * 100 : 100;

    els.playedBar.style.width = `${playedPct}%`;
    els.pillFill.style.width = `${playedPct}%`;
    els.bufferedBar.style.width = `${Math.max(playedPct, bufferedPct)}%`;

    els.counter.textContent = `${activeIdx + 1} / ${state.totalChunks}`;
    els.time.textContent = state.duration > 0 ? `${formatTime(state.currentTime)} / ${formatTime(state.duration)}` : "Live";
    els.rate.textContent = `${Number(state.rate || 1).toFixed(2).replace(/\.00$/, ".0")}x`;

    renderTranscript(state.chunks, activeIdx, state.responseHash);

    if (state.error) {
      els.toast.textContent = state.error;
      els.toast.className = "ss-toast error ss-expanded-only";
    } else if (state.isOfflineFallback) {
      els.toast.textContent = `Wi-Fi / API fallback active — using ${PROVIDER_LABELS[state.providerUsed] || "local speech"}`;
      els.toast.className = "ss-toast ss-expanded-only";
    } else {
      els.toast.className = "ss-toast hidden ss-expanded-only";
    }
  }

  function requestStateSync() {
    sendSwMessage({ action: "player:get-state" }, (res) => {
      if (res?.state) {
        renderState(res.state);
      }
    });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.action === "player:state") {
      renderState(message.state);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestStateSync();
    }
  });

  window.addEventListener("pageshow", requestStateSync);

  requestStateSync();

  globalScope.SimplifySpeakPlayerUI = { renderState };
})(window);
