// test_check.js - Validation and unit tests for Simplify & Speak MV3 Chrome Extension

const fs = require("fs");
const path = require("path");
const assert = require("assert");

console.log("Starting Self-Check for Simplify & Speak (MV3)...\n");

// 1. Verify Manifest V3 and all referenced files
const manifestPath = path.join(__dirname, "manifest.json");
assert.ok(fs.existsSync(manifestPath), "manifest.json does not exist");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

assert.strictEqual(manifest.manifest_version, 3, "Manifest version must be 3");
assert.strictEqual(manifest.name, "Simplify & Speak", "Manifest name must be Simplify & Speak");

for (const perm of ["storage", "offscreen"]) {
  assert.ok(manifest.permissions.includes(perm), `Missing permission: ${perm}`);
}
assert.ok(!manifest.permissions.includes("activeTab"), "Unused activeTab permission should be removed");
assert.ok(fs.existsSync(path.join(__dirname, "PRIVACY.md")), "PRIVACY.md must exist for Chrome Web Store submission");

for (const host of [
  "https://gemini.google.com/*",
  "https://chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://*.tts.speech.microsoft.com/*",
  "https://generativelanguage.googleapis.com/*",
  "https://api.elevenlabs.io/*"
]) {
  assert.ok(manifest.host_permissions.includes(host), `Missing host_permission: ${host}`);
}

// Ensure PNG icons only (no SVG in manifest.json)
for (const size of ["16", "48", "128"]) {
  const iconRel = manifest.icons?.[size];
  assert.ok(iconRel && iconRel.endsWith(".png"), `icons.${size} must be a PNG`);
  const iconAbs = path.join(__dirname, iconRel);
  assert.ok(fs.existsSync(iconAbs), `Missing icon: ${iconRel}`);
  const header = fs.readFileSync(iconAbs).subarray(0, 8);
  assert.ok(header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${iconRel} is not a valid PNG`);
}

// Verify background, options, offscreen, content scripts, and web_accessible_resources
const requiredFiles = [
  manifest.background.service_worker,
  manifest.options_ui.page,
  "src/options/options.js",
  "src/options/options.css",
  "src/offscreen/offscreen.html",
  "src/offscreen/offscreen.js",
  "src/tts/provider-router.js",
  "src/tts/audio-cache.js",
  ...manifest.content_scripts.flatMap((g) => g.js || []),
  ...manifest.web_accessible_resources.flatMap((w) => w.resources || [])
];

for (const rel of requiredFiles) {
  const abs = path.join(__dirname, rel);
  assert.ok(fs.existsSync(abs), `Missing required file: ${rel}`);
}

console.log("Manifest V3 & file structure check: PASSED");

// 2. Verify legacy non-extension folders are gone
for (const legacy of ["android_assistant_app", "mobile_app", "executable", ".github", "icon.svg"]) {
  assert.ok(!fs.existsSync(path.join(__dirname, legacy)), `Legacy path still exists: ${legacy}`);
}
console.log("Legacy cleanup check: PASSED");

// 3. Unit test parser chunking & smart DOM-to-Speech rules
const parser = require("./src/content/parser.js");
const longText = "First sentence is short. Second sentence ends here. Third sentence starts a new chunk. Fourth sentence finishes.";
const sentenceChunks = parser.splitIntoSentenceChunks(longText, "paragraph", "p", 400);

assert.strictEqual(sentenceChunks.length, 2, "Parser should group 2 sentences per chunk");
assert.strictEqual(sentenceChunks[0].ssmlPauseMs, 220, "Mid-paragraph chunk should have 220ms pause");
assert.strictEqual(sentenceChunks[1].ssmlPauseMs, 400, "End-of-paragraph chunk should have 400ms pause");

// Verify markdown & URL stripping
const noisy = "Check **this** out at https://example.com/very/long/path and `inline`.";
const cleanedChunks = parser.splitIntoSentenceChunks(noisy, "paragraph", "p", 400);
assert.ok(!cleanedChunks[0].text.includes("**") && !cleanedChunks[0].text.includes("https://"), "Markdown & URLs should be cleaned");

// Verify parseElementToChunks returns { chunks, responseHash }
const emptyResult = parser.parseElementToChunks(null);
assert.ok(Array.isArray(emptyResult.chunks) && typeof emptyResult.responseHash === "string", "parseElementToChunks must return { chunks, responseHash }");
console.log("Parser chunking & cleanup check: PASSED");

// 4. End-to-end parseElementToChunks test with lightweight mock DOM
function createMockDom() {
  class MockTextNode {
    constructor(text, ownerDocument) {
      this.nodeType = 3;
      this.textContent = String(text);
      this.parentElement = null;
      this.ownerDocument = ownerDocument;
    }
    cloneNode() {
      return new MockTextNode(this.textContent, this.ownerDocument);
    }
  }

  function matchesSimple(el, part) {
    if (!el || el.nodeType !== 1) return false;
    let rest = part;
    const attrMatch = rest.match(/\[([^=\]]+)(?:="([^"]*)")?\]/);
    if (attrMatch) {
      const [, attrName, attrVal] = attrMatch;
      if (!(attrName in el.attributes)) return false;
      if (attrVal !== undefined && el.attributes[attrName] !== attrVal) return false;
      rest = rest.replace(attrMatch[0], "");
    }
    const classParts = rest.split(".");
    const tagPart = classParts.shift();
    if (tagPart && el.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    const classes = (el.className || "").split(/\s+/).filter(Boolean);
    return classParts.every((cls) => classes.includes(cls));
  }

  function matchesSelector(el, selector) {
    const parts = selector.trim().split(/\s+/);
    if (!matchesSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  class MockElement {
    constructor(tagName, attrs = {}, ownerDocument = null) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.attributes = { ...attrs };
      this.className = attrs.class || "";
      this.childNodes = [];
      this.parentElement = null;
      this.ownerDocument = ownerDocument;
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }
    get textContent() {
      return this.childNodes.map((n) => n.textContent).join("");
    }
    appendChild(node) {
      node.parentElement = this;
      this.childNodes.push(node);
      return node;
    }
    cloneNode(deep = false) {
      const copy = new MockElement(this.tagName, this.attributes, this.ownerDocument);
      if (deep) {
        for (const child of this.childNodes) {
          copy.appendChild(child.cloneNode(true));
        }
      }
      return copy;
    }
    replaceWith(newNode) {
      if (!this.parentElement) return;
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx !== -1) {
        newNode.parentElement = this.parentElement;
        this.parentElement.childNodes.splice(idx, 1, newNode);
      }
      this.parentElement = null;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx !== -1) this.parentElement.childNodes.splice(idx, 1);
      this.parentElement = null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    closest(selectorList) {
      const selectors = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur) {
        if (selectors.some((sel) => matchesSelector(cur, sel))) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selectorList) {
      const selectors = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (selectors.some((sel) => matchesSelector(child, sel))) {
            results.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return results;
    }
    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    }
  }

  const doc = {
    createTextNode(text) {
      return new MockTextNode(text, doc);
    }
  };

  function h(tag, attrs, ...children) {
    const el = new MockElement(tag, attrs || {}, doc);
    for (const child of children.flat()) {
      if (child === null || child === undefined) continue;
      el.appendChild(typeof child === "string" ? doc.createTextNode(child) : child);
    }
    return el;
  }

  return { h };
}

const { h } = createMockDom();
const sampleResponse = h(
  "div",
  { class: "model-response" },
  h(
    "p",
    null,
    "Here is the summary. See ",
    h("a", { href: "https://example.com/docs" }, "the documentation"),
    " or visit https://raw.example.com/path/to/resource for details."
  ),
  h(
    "table",
    null,
    h("thead", null, h("tr", null, h("th", null, "Model"), h("th", null, "Speed"))),
    h(
      "tbody",
      null,
      h("tr", null, h("td", null, "Azure F0"), h("td", null, "Fast")),
      h("tr", null, h("td", null, "Piper"), h("td", null, "Offline"))
    )
  ),
  h(
    "pre",
    null,
    h("code", { class: "language-python" }, "def hello():\n    print('world')\n")
  ),
  h("p", null, "Final paragraph wraps up the answer.")
);

const parsed = parser.parseElementToChunks(sampleResponse);
assert.ok(parsed.responseHash.startsWith("resp_"), "responseHash should start with resp_");
assert.strictEqual(parsed.chunks.length, 5, "Expected 5 chunks (1 intro p, 2 table rows, 1 code block, 1 final p)");

// Paragraph + raw URL / anchor cleanup
assert.strictEqual(parsed.chunks[0].type, "paragraph");
assert.ok(parsed.chunks[0].text.includes("the documentation"), "Anchor label should be preserved");
assert.ok(!parsed.chunks[0].text.includes("https://"), "Raw URLs must be stripped/replaced");
assert.ok(parsed.chunks[0].text.includes("link"), "Raw URL should be replaced with 'link'");

// Multi-row table with column headers and row transitions
assert.strictEqual(parsed.chunks[1].type, "table");
assert.strictEqual(parsed.chunks[1].text, "First row, Model: Azure F0, Speed: Fast.");
assert.strictEqual(parsed.chunks[2].type, "table");
assert.strictEqual(parsed.chunks[2].text, "Final row, Model: Piper, Speed: Offline.");

// Python code block spoken cue
assert.strictEqual(parsed.chunks[3].type, "code");
assert.strictEqual(parsed.chunks[3].text, "There is a Python code block here.");

// Final paragraph
assert.strictEqual(parsed.chunks[4].type, "paragraph");
assert.strictEqual(parsed.chunks[4].text, "Final paragraph wraps up the answer.");

console.log("Parser end-to-end DOM check (paragraphs, table, Python code, raw URLs): PASSED");

// 5. Regression tests: nested code in <li>, <td>-only tables, and abbreviations
const nestedListDoc = h(
  "div",
  null,
  h(
    "ol",
    null,
    h(
      "li",
      null,
      "Install the package.",
      h("pre", null, h("code", { class: "language-bash" }, "npm install"))
    )
  )
);
const nestedParsed = parser.parseElementToChunks(nestedListDoc);
assert.strictEqual(nestedParsed.chunks.length, 2, "Nested code block inside <li> must not be dropped");
assert.strictEqual(nestedParsed.chunks[0].type, "list");
assert.strictEqual(nestedParsed.chunks[1].type, "code");
assert.strictEqual(nestedParsed.chunks[1].text, "There is a Bash code block here.");

const tdOnlyTable = h(
  "div",
  null,
  h(
    "table",
    null,
    h("tr", null, h("td", null, "Alpha"), h("td", null, "100")),
    h("tr", null, h("td", null, "Beta"), h("td", null, "200"))
  )
);
const tdTableParsed = parser.parseElementToChunks(tdOnlyTable);
assert.strictEqual(tdTableParsed.chunks.length, 2, "<td>-only table should read all rows cleanly");
assert.strictEqual(tdTableParsed.chunks[0].text, "First row, Alpha, 100.");
assert.strictEqual(tdTableParsed.chunks[1].text, "Final row, Beta, 200.");

const abbrevText = "Dr. Smith visited the U.S. yesterday, e.g. New York. It was great.";
const abbrevChunks = parser.splitIntoSentenceChunks(abbrevText, "paragraph", "p", 400);
assert.strictEqual(abbrevChunks.length, 1, "Abbreviations (Dr., U.S., e.g.) must not shatter sentences");
assert.strictEqual(abbrevChunks[0].text, abbrevText);

console.log("Regression checks (nested <li> code, <td>-only table, abbreviations): PASSED");

console.log("\nAll self-checks passed.");
