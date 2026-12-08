// Smart DOM-to-Speech parser for Gemini & ChatGPT responses
// Returns { chunks: [{ id, index, text, ssmlPauseMs, type, sourceElementSelector }], responseHash }

(function (globalScope) {
  const MAX_SENTENCES_PER_CHUNK = 2;
  const ABBREV_SENTINEL = "\u0000";
  const ABBREV_REGEX = /\b(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|Fig|U\.S|U\.K|e\.g|i\.e)\./gi;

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

  function splitSentencesSafe(cleaned) {
    // Protect periods inside common abbreviations (Dr., U.S., e.g., i.e., vs.)
    const masked = cleaned
      .replace(/U\.S\./g, `U${ABBREV_SENTINEL}S${ABBREV_SENTINEL}`)
      .replace(/U\.K\./g, `U${ABBREV_SENTINEL}K${ABBREV_SENTINEL}`)
      .replace(/e\.g\./gi, (m) => m.replace(/\./g, ABBREV_SENTINEL))
      .replace(/i\.e\./gi, (m) => m.replace(/\./g, ABBREV_SENTINEL))
      .replace(ABBREV_REGEX, (m) => m.slice(0, -1) + ABBREV_SENTINEL);

    return masked
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.replaceAll(ABBREV_SENTINEL, ".").trim())
      .filter(Boolean);
  }

  function splitIntoSentenceChunks(text, type, sourceElementSelector, endPauseMs) {
    const cleaned = cleanText(text);
    if (!cleaned) return [];

    const sentences = splitSentencesSafe(cleaned);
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

  function parseTable(tableEl, rootEl, options = {}) {
    const selector = buildSelector(tableEl, rootEl);
    if (options.narrateTables === false) {
      return [
        {
          type: "table",
          text: "There is a table here.",
          ssmlPauseMs: 360,
          sourceElementSelector: selector
        }
      ];
    }

    const theadRow = tableEl.querySelector("thead tr");
    const firstRow = tableEl.querySelector("tr");
    const headerRow = theadRow || (firstRow && firstRow.querySelectorAll("th").length > 0 ? firstRow : null);
    const headers = headerRow
      ? Array.from(headerRow.querySelectorAll("th, td")).map((cell) => extractReadableText(cell))
      : [];

    const dataRows = Array.from(tableEl.querySelectorAll("tbody tr, tr")).filter((row) => {
      if (headerRow && row === headerRow) return false;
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

  function parseList(listEl, rootEl, options = {}) {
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

      // Recurse into nested code blocks, tables, and sub-lists in DOM order
      const nestedBlocks = Array.from(li.querySelectorAll("pre, code-block, table, ul, ol")).filter((nested) => {
        const closestBlock = nested.parentElement?.closest("pre, code-block, table, ul, ol");
        return closestBlock === listEl || (closestBlock && !li.contains(closestBlock));
      });

      for (const nested of nestedBlocks) {
        const nTag = nested.tagName;
        if (nTag === "PRE" || nTag === "CODE-BLOCK") {
          chunks.push(...parseCodeBlock(nested, rootEl, options));
        } else if (nTag === "TABLE") {
          chunks.push(...parseTable(nested, rootEl, options));
        } else if (nTag === "UL" || nTag === "OL") {
          chunks.push(...parseList(nested, rootEl, options));
        }
      }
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

  function parseCodeBlock(blockEl, rootEl, options = {}) {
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

    const selector = buildSelector(blockEl, rootEl);
    if (options.skipCodeBlocks === false) {
      const raw = (codeEl.innerText !== undefined ? codeEl.innerText : codeEl.textContent || "").trim();
      const prefix = lang ? `${lang} code: ` : "Code: ";
      return splitIntoSentenceChunks(`${prefix}${raw.slice(0, 400)}`, "code", selector, 360);
    }

    const spokenCue = lang ? `There is a ${lang} code block here.` : "There is a code block here.";
    return [
      {
        type: "code",
        text: spokenCue,
        ssmlPauseMs: 360,
        sourceElementSelector: selector
      }
    ];
  }

  function parseElementToChunks(rootEl, options = {}) {
    const opts = {
      narrateTables: options.narrateTables !== false,
      skipCodeBlocks: options.skipCodeBlocks !== false
    };
    if (!rootEl) return { chunks: [], responseHash: "empty_0" };

    const rawChunks = [];
    const blockSelector = "h1, h2, h3, h4, h5, h6, p, blockquote, ul, ol, table, pre, code-block";
    const blocks = Array.from(rootEl.querySelectorAll(blockSelector)).filter((el) => {
      const parentBlock = el.parentElement?.closest("li, td, th, blockquote, pre, code-block, table, ul, ol");
      return !parentBlock || !rootEl.contains(parentBlock);
    });

    if (blocks.length === 0) {
      const fallbackText = extractReadableText(rootEl);
      rawChunks.push(...splitIntoSentenceChunks(fallbackText, "paragraph", "", 400));
    } else {
      for (const el of blocks) {
        const tag = el.tagName;
        if (tag === "PRE" || tag === "CODE-BLOCK") {
          rawChunks.push(...parseCodeBlock(el, rootEl, opts));
        } else if (tag === "TABLE") {
          rawChunks.push(...parseTable(el, rootEl, opts));
        } else if (tag === "UL" || tag === "OL") {
          rawChunks.push(...parseList(el, rootEl, opts));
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
