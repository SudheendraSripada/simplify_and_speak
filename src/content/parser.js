// Smart DOM-to-Speech parser for Gemini & ChatGPT responses
// Returns { chunks: [{ id, index, text, ssmlPauseMs, type, sourceElementSelector }], responseHash }

(function (globalScope) {
  const MAX_SENTENCES_PER_CHUNK = 2;

  const NOISE_SELECTORS = [
    "button",
    "svg",
    ".mat-icon",
    ".cdk-visually-hidden",
    ".sr-only",
    ".ss-sider-bar-host",
    ".code-block-decoration",
    ".table-footer",
    "sources-carousel-inline",
    "source-footnote"
  ].join(", ");

  function fnv1aHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function cleanText(raw) {
    return (raw || "")
      .replace(/https?:\/\/[^\s)]+/g, "link")
      .replace(/(\*\*|__|~~|`|#{1,6}\s?)/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function extractReadableText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);

    // Preserve anchor text for links instead of raw URLs
    clone.querySelectorAll("a[href]").forEach((a) => {
      const label = (a.textContent || "").trim();
      if (label && !/^https?:\/\//i.test(label)) {
        a.replaceWith(clone.ownerDocument.createTextNode(` ${label} `));
      } else {
        a.replaceWith(clone.ownerDocument.createTextNode(" link "));
      }
    });

    // Replace KaTeX math blocks with readable TeX/label instead of duplicated visual spans
    clone.querySelectorAll(".katex").forEach((katexEl) => {
      const tex = katexEl.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
      katexEl.replaceWith(clone.ownerDocument.createTextNode(tex ? ` ${tex} ` : " math expression "));
    });

    clone.querySelectorAll(NOISE_SELECTORS).forEach((noise) => noise.remove());

    return cleanText(clone.innerText !== undefined ? clone.innerText : clone.textContent);
  }

  function buildSelector(el, rootEl) {
    if (!el || !rootEl || el === rootEl) return "";
    const parts = [];
    let cur = el;
    while (cur && cur !== rootEl && cur.parentElement) {
      const tag = cur.tagName.toLowerCase();
      const siblings = Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName);
      const nth = siblings.indexOf(cur) + 1;
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${nth})` : tag);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function splitIntoSentenceChunks(text, type, sourceElementSelector, endPauseMs) {
    const cleaned = cleanText(text);
    if (!cleaned) return [];

    const sentences = cleaned.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentences.length === 0) return [];

    const chunks = [];
    for (let i = 0; i < sentences.length; i += MAX_SENTENCES_PER_CHUNK) {
      const slice = sentences.slice(i, i + MAX_SENTENCES_PER_CHUNK).join(" ").trim();
      if (!slice) continue;
      const isLast = i + MAX_SENTENCES_PER_CHUNK >= sentences.length;
      chunks.push({
        type,
        text: slice,
        ssmlPauseMs: isLast ? endPauseMs : 220,
        sourceElementSelector
      });
    }
    return chunks;
  }

  function parseTable(tableEl, rootEl) {
    const selector = buildSelector(tableEl, rootEl);
    const headerRow = tableEl.querySelector("thead tr") || tableEl.querySelector("tr");
    const headers = headerRow
      ? Array.from(headerRow.querySelectorAll("th, td")).map((cell) => extractReadableText(cell))
      : [];

    const dataRows = Array.from(tableEl.querySelectorAll("tbody tr, tr")).filter((row) => {
      if (row === headerRow && row.querySelectorAll("th").length > 0) return false;
      return row.querySelectorAll("td").length > 0;
    });

    const chunks = [];
    dataRows.forEach((row, idx) => {
      const cells = Array.from(row.querySelectorAll("td"));
      const colPhrases = cells
        .map((cell, cIdx) => {
          const val = extractReadableText(cell);
          if (!val) return "";
          const header = headers[cIdx];
          return header ? `${header}: ${val}` : val;
        })
        .filter(Boolean);

      if (colPhrases.length === 0) return;

      let transition = "Next row";
      if (idx === 0) transition = "First row";
      else if (idx === dataRows.length - 1 && dataRows.length > 1) transition = "Final row";

      const rowText = `${transition}, ${colPhrases.join(", ")}.`;
      chunks.push({
        type: "table",
        text: rowText,
        ssmlPauseMs: 420,
        sourceElementSelector: buildSelector(row, rootEl) || selector
      });
    });

    return chunks;
  }

  function parseList(listEl, rootEl) {
    const isOrdered = listEl.tagName === "OL";
    const items = Array.from(listEl.children).filter((el) => el.tagName === "LI");
    const chunks = [];

    items.forEach((li, idx) => {
      const clone = li.cloneNode(true);
      clone.querySelectorAll("pre, code-block, table, ul, ol").forEach((nested) => nested.remove());
      const text = extractReadableText(clone);
      const selector = buildSelector(li, rootEl);

      if (text) {
        const prefix = isOrdered ? `Item ${idx + 1}: ` : "";
        chunks.push(...splitIntoSentenceChunks(`${prefix}${text}`, "list", selector, 300));
      }

      Array.from(li.children)
        .filter((child) => child.tagName === "UL" || child.tagName === "OL")
        .forEach((nestedList) => {
          chunks.push(...parseList(nestedList, rootEl));
        });
    });

    return chunks;
  }

  function formatLanguageName(rawLang) {
    const map = {
      js: "JavaScript",
      javascript: "JavaScript",
      ts: "TypeScript",
      typescript: "TypeScript",
      py: "Python",
      python: "Python",
      cpp: "C++",
      csharp: "C#",
      cs: "C#",
      bash: "Bash",
      sh: "Shell",
      sql: "SQL",
      json: "JSON",
      html: "HTML",
      css: "CSS"
    };
    const key = (rawLang || "").toLowerCase().trim();
    return map[key] || (rawLang ? rawLang.charAt(0).toUpperCase() + rawLang.slice(1) : "");
  }

  function parseCodeBlock(blockEl, rootEl) {
    const codeEl = blockEl.querySelector("code") || blockEl.querySelector("pre") || blockEl;
    let lang = "";
    const langMatch = (codeEl.className || "").match(/language-([a-zA-Z0-9_+-]+)/);
    if (langMatch) {
      lang = formatLanguageName(langMatch[1]);
    } else {
      const headerLabel = blockEl.querySelector(".code-block-decoration span, .bg-token-sidebar-surface-primary span");
      const labelText = cleanText(headerLabel?.textContent || "");
      if (labelText && labelText.length < 24 && !/copy/i.test(labelText)) {
        lang = formatLanguageName(labelText);
      }
    }

    const spokenCue = lang ? `There is a ${lang} code block here.` : "There is a code block here.";
    return [
      {
        type: "code",
        text: spokenCue,
        ssmlPauseMs: 360,
        sourceElementSelector: buildSelector(blockEl, rootEl)
      }
    ];
  }

  function parseElementToChunks(rootEl) {
    if (!rootEl) return { chunks: [], responseHash: "empty_0" };

    const rawChunks = [];
    const blockSelector = "h1, h2, h3, h4, h5, h6, p, blockquote, ul, ol, table, pre, code-block";
    const blocks = Array.from(rootEl.querySelectorAll(blockSelector)).filter((el) => {
      const parentBlock = el.parentElement?.closest("li, td, th, blockquote, pre, code-block, table");
      return !parentBlock || !rootEl.contains(parentBlock);
    });

    if (blocks.length === 0) {
      const fallbackText = extractReadableText(rootEl);
      rawChunks.push(...splitIntoSentenceChunks(fallbackText, "paragraph", "", 400));
    } else {
      for (const el of blocks) {
        const tag = el.tagName;
        if (tag === "PRE" || tag === "CODE-BLOCK") {
          rawChunks.push(...parseCodeBlock(el, rootEl));
        } else if (tag === "TABLE") {
          rawChunks.push(...parseTable(el, rootEl));
        } else if (tag === "UL" || tag === "OL") {
          rawChunks.push(...parseList(el, rootEl));
        } else {
          const isHeading = tag.startsWith("H");
          const text = extractReadableText(el);
          if (text) {
            rawChunks.push(
              ...splitIntoSentenceChunks(
                text,
                isHeading ? "heading" : "paragraph",
                buildSelector(el, rootEl),
                isHeading ? 550 : 400
              )
            );
          }
        }
      }
    }

    const combinedText = rawChunks.map((c) => c.text).join(" ");
    const responseHash = `resp_${fnv1aHash(combinedText)}_${rawChunks.length}`;
    const chunks = rawChunks.map((c, idx) => ({
      id: `${responseHash}_${idx}`,
      index: idx,
      text: c.text,
      ssmlPauseMs: c.ssmlPauseMs,
      type: c.type,
      sourceElementSelector: c.sourceElementSelector || ""
    }));

    return { chunks, responseHash };
  }

  const api = {
    parseElementToChunks,
    splitIntoSentenceChunks,
    extractReadableText
  };
  globalScope.SimplifySpeakParser = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
