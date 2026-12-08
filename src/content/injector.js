// Gemini (top priority) & ChatGPT response detector + Shadow-DOM Sider-style Listen bar

(function () {
  if (window.__ssInjectorInitialized) return;
  window.__ssInjectorInitialized = true;

  const INJECTED_ATTR = "data-ss-injected";
  const HOST_CLASS = "ss-sider-bar-host";
  const DEBOUNCE_MS = 450;

  let scanTimer = null;
  let navRescanTimer = null;
  let lastUrl = window.location.href;
  const stabilityMap = new WeakMap(); // Tracks text length across ticks to avoid injecting mid-stream
  const injectedHostMap = new WeakMap(); // Maps container -> { host, contentEl } to prevent leaks/duplicates

  function detectPlatform() {
    const host = window.location.hostname;
    if (host.includes("gemini.google.com")) return "gemini";
    if (host.includes("chatgpt.com") || host.includes("chat.openai.com")) return "chatgpt";
    return "unknown";
  }

  function isResponseStreaming(platform, container) {
    if (platform === "gemini") {
      if (container.hasAttribute("pending") || container.getAttribute("aria-busy") === "true") {
        return true;
      }
      if (document.querySelector('button[aria-label*="Stop" i], .stop-button, mat-spinner')) {
        // If a global stop/spinner is active and this is the latest response, wait
        const all = document.querySelectorAll("model-response, .response-container");
        if (all.length > 0 && all[all.length - 1] === container) {
          return true;
        }
      }
      return false;
    }

    if (platform === "chatgpt") {
      if (container.querySelector(".result-streaming") || container.closest(".result-streaming")) {
        return true;
      }
      if (document.querySelector('[data-testid="stop-button"]')) {
        const all = document.querySelectorAll('[data-message-author-role="assistant"]');
        if (all.length > 0 && all[all.length - 1] === container) {
          return true;
        }
      }
      return false;
    }

    return false;
  }

  function findContentElement(platform, container) {
    if (platform === "gemini") {
      return (
        container.querySelector("message-content .markdown-main-panel") ||
        container.querySelector("message-content .markdown") ||
        container.querySelector(".model-response-text .markdown") ||
        container.querySelector(".model-response-text") ||
        container.querySelector("message-content")
      );
    }
    if (platform === "chatgpt") {
      return container.querySelector(".markdown.prose, .markdown") || container;
    }
    return null;
  }

  function findResponses(platform) {
    if (platform === "gemini") {
      const results = [];
      const containers = document.querySelectorAll("model-response, .response-container");
      for (const container of containers) {
        const contentEl = findContentElement(platform, container);
        if (!contentEl) continue;

        const actionBar =
          container.querySelector(".response-footer") ||
          container.querySelector("message-actions") ||
          container.querySelector('[data-test-id="message-actions"]') ||
          container.querySelector(".buttons-container");

        results.push({ container, contentEl, actionBar, title: "Gemini Response" });
      }
      return results;
    }

    if (platform === "chatgpt") {
      const results = [];
      const containers = document.querySelectorAll('[data-message-author-role="assistant"]');
      for (const container of containers) {
        const contentEl = findContentElement(platform, container);
        const turnRoot = container.closest("article") || container.parentElement;
        const actionBar =
          turnRoot?.querySelector('[data-testid="copy-turn-action-button"]')?.parentElement ||
          turnRoot?.querySelector(".justify-start .flex.items-center");

        results.push({ container, contentEl, actionBar, title: "ChatGPT Response" });
      }
      return results;
    }

    return [];
  }

  function createShadowControlBar(container, contentEl, title) {
    const host = document.createElement("div");
    host.className = HOST_CLASS;
    const shadow = host.attachShadow({ mode: "open" });

    let selectedMode = "as-is"; // "as-is" | "simplify"

    const style = document.createElement("style");
    style.textContent = `
      :host {
        display: block;
        margin: 8px 0 4px 0;
        font-family: "Plus Jakarta Sans", "Inter", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
      }
      .bar {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 6px;
        border-radius: 999px;
        background: rgba(16, 19, 28, 0.9);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        border: 1px solid rgba(255, 255, 255, 0.09);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.38);
      }
      .listen-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 12px;
        border-radius: 999px;
        border: none;
        background: linear-gradient(135deg, #10F5A0, #09C67E);
        color: #0B0D13;
        font-size: 12px;
        font-weight: 700;
        line-height: 1.3;
        cursor: pointer;
        transition: filter 0.15s ease, transform 0.12s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .listen-btn:hover {
        filter: brightness(1.06);
        transform: translateY(-0.5px);
      }
      .listen-btn:active {
        transform: scale(0.97);
      }
      .listen-btn svg {
        width: 13px;
        height: 13px;
        flex-shrink: 0;
      }
      .mode-toggle {
        display: inline-flex;
        align-items: center;
        background: rgba(11, 13, 19, 0.85);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 999px;
        padding: 2px;
        gap: 2px;
      }
      .mode-pill {
        border: none;
        background: transparent;
        color: #a1a1aa;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 999px;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .mode-pill.active {
        background: linear-gradient(135deg, #10F5A0, #09C67E);
        color: #0B0D13;
      }
      .mode-pill:hover:not(.active) {
        color: #f4f4f5;
      }
    `;

    const bar = document.createElement("div");
    bar.className = "bar";
    bar.innerHTML = `
      <button type="button" class="listen-btn" title="Listen to this response">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 18v-6a9 9 0 0 1 18 0v6"></path>
          <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"></path>
        </svg>
        <span>Listen</span>
      </button>
      <div class="mode-toggle" role="group" aria-label="Reading mode">
        <button type="button" class="mode-pill active" data-mode="as-is">Read As-Is</button>
        <button type="button" class="mode-pill" data-mode="simplify">Simplify</button>
      </div>
    `;

    const modePills = bar.querySelectorAll(".mode-pill");
    const applyModeUI = (mode) => {
      selectedMode = mode === "simplify" ? "simplify" : "as-is";
      modePills.forEach((p) => p.classList.toggle("active", p.dataset.mode === selectedMode));
    };

    try {
      chrome.storage.local.get(["defaultMode"], (res) => {
        if (!chrome.runtime.lastError && res?.defaultMode) {
          applyModeUI(res.defaultMode);
        }
      });
    } catch {
      // ignore if extension context invalidated
    }

    modePills.forEach((pill) => {
      pill.addEventListener("click", (e) => {
        e.stopPropagation();
        applyModeUI(pill.dataset.mode);
      });
    });

    bar.querySelector(".listen-btn").addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();

      const activeContentEl = contentEl.isConnected
        ? contentEl
        : findContentElement(detectPlatform(), container) || contentEl;

      const startWithSettings = (settings = {}) => {
        const parsed = window.SimplifySpeakParser?.parseElementToChunks(activeContentEl, {
          narrateTables: settings.narrateTables !== false,
          skipCodeBlocks: settings.skipCodeBlocks !== false
        });
        if (!parsed || parsed.chunks.length === 0) return;

        try {
          chrome.runtime.sendMessage(
            {
              action: "player:start",
              title,
              mode: selectedMode,
              responseHash: parsed.responseHash,
              chunks: parsed.chunks
            },
            () => {
              void chrome.runtime.lastError;
            }
          );
        } catch {
          // Extension context invalidated after reload
        }
      };

      try {
        chrome.storage.local.get(["narrateTables", "skipCodeBlocks"], (settings) => {
          startWithSettings(chrome.runtime.lastError ? {} : settings);
        });
      } catch {
        startWithSettings({});
      }
    });

    shadow.appendChild(style);
    shadow.appendChild(bar);
    return host;
  }

  function hasExistingBar(container, actionBar) {
    if (container.querySelector(`.${HOST_CLASS}`)) return true;
    if (actionBar?.nextElementSibling?.classList?.contains(HOST_CLASS)) return true;
    return false;
  }

  function scanAndInject() {
    const platform = detectPlatform();
    if (platform === "unknown") return;

    const responses = findResponses(platform);
    let needsRecheck = false;

    for (const { container, contentEl, actionBar, title } of responses) {
      const tracked = injectedHostMap.get(container);
      if (container.getAttribute(INJECTED_ATTR) === "true") {
        if (tracked?.host?.isConnected && tracked.contentEl === contentEl) {
          continue;
        }
        if (!tracked && hasExistingBar(container, actionBar)) {
          continue;
        }
        // Container was reused or its injected bar was detached during SPA re-render
        if (tracked?.host?.isConnected) {
          tracked.host.remove();
        }
        container.removeAttribute(INJECTED_ATTR);
        injectedHostMap.delete(container);
        stabilityMap.delete(container);
      }

      if (hasExistingBar(container, actionBar)) {
        container.setAttribute(INJECTED_ATTR, "true");
        continue;
      }

      const textLen = (contentEl.innerText || "").trim().length;
      if (textLen < 15) continue;

      if (isResponseStreaming(platform, container)) {
        stabilityMap.set(container, textLen);
        needsRecheck = true;
        continue;
      }

      // Ensure text has stabilized since previous tick before marking complete
      const prevLen = stabilityMap.get(container);
      if (prevLen !== textLen) {
        stabilityMap.set(container, textLen);
        needsRecheck = true;
        continue;
      }

      container.setAttribute(INJECTED_ATTR, "true");
      const barHost = createShadowControlBar(container, contentEl, title);
      injectedHostMap.set(container, { host: barHost, contentEl });

      if (actionBar && actionBar.parentElement) {
        actionBar.insertAdjacentElement("afterend", barHost);
      } else {
        container.appendChild(barHost);
      }
    }

    if (needsRecheck) {
      scheduleScan();
    }
  }

  function clearTimers() {
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (navRescanTimer) {
      clearTimeout(navRescanTimer);
      navRescanTimer = null;
    }
  }

  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(scanAndInject, DEBOUNCE_MS);
  }

  const observer = new MutationObserver(scheduleScan);

  function attachObserver() {
    observer.disconnect();
    const target = document.body || document.documentElement;
    if (target) {
      observer.observe(target, { childList: true, subtree: true, characterData: true });
    }
  }

  function handleNavigation() {
    const currentUrl = window.location.href;
    if (currentUrl === lastUrl) return;
    lastUrl = currentUrl;
    clearTimers();
    attachObserver();
    scheduleScan();
    navRescanTimer = setTimeout(scanAndInject, 900);
  }

  if (!history.__ssPatched) {
    history.__ssPatched = true;
    const origPushState = history.pushState;
    const origReplaceState = history.replaceState;
    history.pushState = function (...args) {
      const result = origPushState.apply(this, args);
      handleNavigation();
      return result;
    };
    history.replaceState = function (...args) {
      const result = origReplaceState.apply(this, args);
      handleNavigation();
      return result;
    };
  }

  window.addEventListener("popstate", handleNavigation);
  window.addEventListener("hashchange", handleNavigation);
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    clearTimers();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      attachObserver();
      scheduleScan();
    }
  });

  attachObserver();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      attachObserver();
      scheduleScan();
    });
  } else {
    scheduleScan();
  }
})();
