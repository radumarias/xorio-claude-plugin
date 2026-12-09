#!/usr/bin/env node
// sweep.mjs: the mechanical stage of /xorio:mallware-check.
//
// Reads an UNTRUSTED directory byte for byte and prints severity-ordered leads.
// Invariants (sweep.test.mjs pins them):
//   - nothing from the target is executed, imported or evaluated. The only child
//     process is `git`, hardened, pointed at an explicit git directory, and only
//     after that repository's config passed a plain-text gate (a hostile
//     .git/config can make `git log` run a program);
//   - no symlink is followed, no fifo / socket / device is opened, nothing is written;
//   - ignore files and NUL bytes hide nothing: every regular file is read directly;
//   - every excerpt is bounded, with control and invisible characters made visible;
//   - protected-name files (.env, keys, credentials) are classified here and their
//     content is never printed. One exception, because it is the finding itself: the
//     value of a variable that makes a tool load code (NODE_OPTIONS, LD_PRELOAD ...),
//     with anything token-shaped masked.
//
// Runtime: Node 18+, stdlib only. Tables live in sweep-tables.mjs.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  KCI, CODE_EXT, TEXT_EXT, PROSE_EXT, BIN_EXT, EXEC_KINDS, ARCHIVE_KINDS, LAUNCHER_EXT, PICKLE_EXT, SCRIPT_SHAPE,
  DEP_DIRS, PROTECTED, EXEC_ENV_KEY, SURFACES, AUTO_GROUPS, LIFECYCLE_SCRIPTS, SETTINGS_EXEC_KEYS,
  CMD_FLAGS, LENSES,
} from "./sweep-tables.mjs";

export const LIM = {
  fileBytes: 32 * 1024 * 1024, // content scanned per file
  lightBytes: 1024 * 1024, // per file inside installed-dependency directories
  files: 300_000,
  depth: 64,
  ev: 160, // characters of evidence per finding
  perFileCheck: 5, // findings listed per (file, check); the rest are counted
  budgetMs: 90_000,
  depsBudgetMs: 25_000,
  outChars: 26_000, // stays under the Bash tool's output limit, so the top is never cut
};
const SEV = { CRITICAL: 0, REVIEW: 1, INFO: 2 };
const LENS_NAMES = Object.keys(LENSES);

// ------------------------------------------------------------------ text utils
/**
 * A character class from hex code-point ranges. Built at run time on purpose: this
 * file must hold neither an invisible character nor an escape that a tool could
 * expand into one.
 */
const cpClass = (spec) => spec.split(" ").map((r) => r.split("-").map((h) => String.fromCodePoint(parseInt(h, 16))).join("-")).join("");

// Everything that renders as nothing, moves the cursor, or reorders the line.
const INVIS_SPEC = "0-8 b-1f 7f-9f ad 34f 61c 115f-1160 17b4-17b5 180b-180f 200b-200f 2028-202f 205f-206f 3164 fe00-fe0f feff ffa0 fff9-fffd e0000-e0fff";
const INVIS = new RegExp(`[${cpClass(INVIS_SPEC)}]`, "gu");
const INVIS_ONE = new RegExp(`[${cpClass(INVIS_SPEC)}]`, "u");
// The subset worth a finding in file content (control characters are handled apart).
const INVIS_SCAN = new RegExp(`[${cpClass("ad 34f 61c 115f-1160 180e 200b-200f 2028-202e 2060-2064 2066-2069 3164 fe00-fe0f feff ffa0 e0000-e007f e0100-e01ef")}]`, "gu");
const BLANK_RUN = new RegExp(`[ \\t${cpClass("a0 1680 2000-200a 202f 205f 3000")}]{12,}`, "g");

/** Makes a string safe to print: one line, bounded, nothing invisible. Idempotent. */
export function vis(s, max = LIM.ev) {
  let out = String(s)
    .replace(BLANK_RUN, (m) => `<${m.length} blanks>`)
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(INVIS, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
  if (out.length > max) out = `${out.slice(0, max)}…`;
  return out;
}
const maskUrl = (s) => String(s).replace(/\/\/[^/@\s]+@/g, "//<redacted>@");
const baseOf = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const extOf = (rel) => {
  const b = baseOf(rel);
  const i = b.lastIndexOf(".");
  return i < 0 ? "" : b.slice(i + 1).toLowerCase();
};

function lineIndex(text) {
  const s = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) s.push(i + 1);
  return s;
}
function locate(starts, idx) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: idx - starts[lo] + 1 };
}
/** The match plus a little of its own line on each side. */
function around(text, idx, len, before = 40, after = 100) {
  const ls = text.lastIndexOf("\n", idx - 1) + 1;
  let le = text.indexOf("\n", idx + len);
  if (le === -1) le = text.length;
  const a = Math.max(ls, idx - before);
  const b = Math.min(le, idx + len + after);
  return (a > ls ? "…" : "") + text.slice(a, b) + (b < le ? "…" : "");
}

// --------------------------------------------------------------- byte sniffing
/** What the bytes are, whatever the file is called. */
export function sniff(buf) {
  const n = buf.length;
  if (n === 0) return "empty";
  const b = (o, ...bytes) => n >= o + bytes.length && bytes.every((v, i) => buf[o + i] === v);
  const s = (o, str) => n >= o + str.length && buf.toString("latin1", o, o + str.length) === str;
  if (b(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (b(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (s(0, "GIF87a") || s(0, "GIF89a")) return "gif";
  if (s(0, "RIFF") && s(8, "WEBP")) return "webp";
  if (s(0, "RIFF") && s(8, "WAVE")) return "wav";
  if (s(0, "BM") && n >= 26 && b(6, 0, 0, 0, 0)) return "bmp";
  if (b(0, 0, 0, 1, 0) && n >= 6 && buf[4] > 0 && buf[5] === 0) return "ico";
  if (s(0, "II*\0") || s(0, "MM\0*")) return "tiff";
  if (s(0, "%PDF-")) return "pdf";
  if (s(0, "PK\x03\x04") || s(0, "PK\x05\x06") || s(0, "PK\x07\x08")) return "zip";
  if (b(0, 0x1f, 0x8b)) return "gzip";
  if (s(0, "BZh") && buf[3] >= 0x31 && buf[3] <= 0x39) return "bzip2";
  if (b(0, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) return "xz";
  if (b(0, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return "7z";
  if (s(0, "Rar!\x1a\x07")) return "rar";
  if (b(0, 0x28, 0xb5, 0x2f, 0xfd)) return "zstd";
  if (b(0, 0x04, 0x22, 0x4d, 0x18)) return "lz4";
  if (s(257, "ustar")) return "tar";
  if (s(0, "!<arch>\n")) return "ar";
  if (s(0, "MSCF")) return "cab";
  if (b(0, 0x7f, 0x45, 0x4c, 0x46)) return "elf";
  if (b(0, 0xfe, 0xed, 0xfa, 0xce) || b(0, 0xfe, 0xed, 0xfa, 0xcf) || b(0, 0xce, 0xfa, 0xed, 0xfe) || b(0, 0xcf, 0xfa, 0xed, 0xfe)) return "macho";
  if (b(0, 0xca, 0xfe, 0xba, 0xbe) && n >= 8) return buf.readUInt32BE(4) < 40 ? "macho" : "class";
  if (s(0, "MZ") && n >= 64) {
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 4 > n || s(pe, "PE\0\0")) return "pe";
  }
  if (b(0, 0x00, 0x61, 0x73, 0x6d)) return "wasm";
  if (s(0, "wOFF")) return "woff";
  if (s(0, "wOF2")) return "woff2";
  if (s(0, "OTTO")) return "otf";
  if (s(0, "ttcf")) return "ttc";
  if ((b(0, 0, 1, 0, 0) || s(0, "true") || s(0, "typ1")) && n >= 12 && buf.readUInt16BE(4) > 0 && buf.readUInt16BE(4) < 200) return "ttf";
  if (n >= 36 && b(34, 0x4c, 0x50)) return "eot";
  if (s(0, "SQLite format 3\0")) return "sqlite";
  if (s(4, "ftyp") || s(4, "moov") || s(4, "mdat") || s(4, "wide") || s(4, "free")) return "isobmff";
  if (s(0, "OggS")) return "ogg";
  if (s(0, "fLaC")) return "flac";
  if (b(0, 0x1a, 0x45, 0xdf, 0xa3)) return "ebml";
  if (s(0, "dex\n")) return "dex";
  if (b(0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return "ole";
  if (b(0, 0x4c, 0, 0, 0, 0x01, 0x14, 0x02, 0)) return "lnk";
  if (s(0, "Cr24")) return "crx";
  if (s(0, "ID3")) return "mp3";
  if (b(0, 0, 0, 0, 1) && s(4, "Bud1")) return "dsstore";
  if (buf[0] === 0x80 && buf[1] >= 2 && buf[1] <= 5 && n > 2) return "pickle";
  if (s(0, "#!")) return "script";
  if (b(0, 0xff, 0xfe) || b(0, 0xfe, 0xff)) return "text"; // UTF-16 byte order mark
  if (buf[0] === 0xff && n > 3 && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x18) !== 0x08 && (buf[1] & 0x06) !== 0 && (buf[2] & 0xf0) !== 0xf0 && (buf[2] & 0x0c) !== 0x0c) return "mp3";
  const sample = buf.subarray(0, 8192);
  let nul = 0;
  let ctl = 0;
  let nulEven = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample[i];
    if (c === 0) {
      nul++;
      if ((i & 1) === 0) nulEven++;
    } else if (c < 0x20 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 27) ctl++;
  }
  if (nul) {
    const half = sample.length / 2;
    const odd = nul - nulEven;
    const utf16 = sample.length >= 16 && ((odd > half * 0.6 && nulEven < half * 0.1) || (nulEven > half * 0.6 && odd < half * 0.1));
    return utf16 ? "text" : "data";
  }
  return ctl > sample.length * 0.05 ? "data" : "text";
}
const isTextKind = (k) => k === "text" || k === "script" || k === "empty";

/** Share of bytes that are printable ASCII: tells smuggled text from real binary. */
function asciiShare(buf) {
  if (!buf.length) return 0;
  let ok = 0;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if ((c >= 0x20 && c < 0x7f) || c === 9 || c === 10 || c === 13) ok++;
  }
  return ok / buf.length;
}
/** True when the bytes read as text, even if a NUL byte makes search tools call them binary. */
const readsAsText = (buf, kind) => (isTextKind(kind) && kind !== "empty") || (kind === "data" && asciiShare(buf) >= 0.7);

/** Decodes for scanning. UTF-16 is decoded properly; NUL bytes never stop a scan. */
export function decodeText(buf) {
  const swap = (b) => Buffer.from(b.subarray(0, b.length & ~1)).swap16().toString("utf16le");
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.toString("utf16le", 2), enc: "utf-16le", nul: false };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: swap(buf.subarray(2)), enc: "utf-16be", nul: false };
  const sample = buf.subarray(0, 4096);
  let even = 0;
  let odd = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) i & 1 ? odd++ : even++;
  const half = sample.length / 2;
  if (sample.length >= 16 && odd > half * 0.6 && even < half * 0.1) return { text: buf.toString("utf16le"), enc: "utf-16le", nul: false };
  if (sample.length >= 16 && even > half * 0.6 && odd < half * 0.1) return { text: swap(buf), enc: "utf-16be", nul: false };
  let text = buf.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { text, enc: "utf-8", nul: buf.includes(0) };
}

/** JSON with comments and trailing commas (tasks.json, devcontainer.json, settings.json). */
export function parseJsonc(text) {
  // pass 1 drops comments, pass 2 drops the commas left dangling before a closing bracket
  const pass = (src, step) => {
    let out = "";
    let inStr = false;
    for (let i = 0; i < src.length; ) {
      const c = src[i];
      if (inStr) {
        out += c;
        if (c === "\\") {
          out += src[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (c === '"') inStr = false;
        i++;
      } else if (c === '"') {
        inStr = true;
        out += c;
        i++;
      } else {
        const skipTo = step(src, i);
        if (skipTo > i) {
          out += " ";
          i = skipTo;
        } else {
          out += c;
          i++;
        }
      }
    }
    return out;
  };
  const noComments = pass(text, (s, i) => {
    if (s[i] !== "/") return i;
    if (s[i + 1] === "/") {
      const nl = s.indexOf("\n", i);
      return nl === -1 ? s.length : nl;
    }
    if (s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      return end === -1 ? s.length : end + 2;
    }
    return i;
  });
  return JSON.parse(pass(noComments, (s, i) => {
    if (s[i] !== ",") return i;
    let j = i + 1;
    while (j < s.length && /\s/.test(s[j])) j++;
    return s[j] === "}" || s[j] === "]" ? i + 1 : i;
  }));
}

// ------------------------------------------------------- protected-name files
export function protectedLabel(absPath) {
  for (const r of PROTECTED) if (r.re.test(absPath)) return r.label;
  return null;
}

const CODE_KEY = /^(?:module\.exports|exports\.[\w$]+|(?:window|global|globalThis|self|this|process)\.[\w$.]+)$/;
const CODE_VALUE = /^(?:async\s+)?function\b|^\(?[\w$,\s]*\)?\s*=>|^(?:require|import)\s*\(|^new\s+[\w$.]+\s*\(|^await\s|^class\b/;
const CODE_LINE = /^(?:const|let|var|function|class|import|export|def|from|return|if|for|while|try|async|await|package|using|public|private|require|module|exports|echo|set|eval|exec|source|curl|wget)\b|^#include\b|^<\?php|=>|[;{}]\s*$|\b[\w$.]+\s*\([^)]*\)\s*[;{]?\s*$/;

/** An exec-capable variable's value, with anything that could be a credential masked. */
function safeValue(key, value) {
  if (/token|secret|passw|auth|credential|api_?key|_key$/i.test(key)) return "<value hidden>";
  return vis(maskUrl(value).replace(/[A-Za-z0-9+_=-]{24,}/g, (m) => `<${m.length} chars hidden>`), 100);
}

/** Shape of a protected-name file, without returning its content. */
export function classifyProtected(buf, kind) {
  if (!readsAsText(buf, kind)) return { shape: kind === "empty" ? "empty" : EXEC_KINDS.has(kind) ? "executable" : "binary", keys: 0, exec: [], codeLines: 0 };
  const { text } = decodeText(buf);
  if (/^\s*[{[]/.test(text)) {
    try {
      const j = parseJsonc(text);
      return { shape: "json", keys: j && typeof j === "object" ? Object.keys(j).length : 0, exec: [], codeLines: 0 };
    } catch { /* not JSON: fall through to the line classifier */ }
  }
  const exec = [];
  let keys = 0;
  let other = 0;
  let codeLines = kind === "script" ? 1 : 0;
  let pem = 0;
  let inPem = false;
  let openQuote = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (openQuote) {
      if (line.includes(openQuote)) openQuote = null;
      continue;
    }
    if (inPem) {
      if (/^-----END /.test(line)) inPem = false;
      continue;
    }
    if (line === "" || /^(?:#|;|\/\/)/.test(line) || /^\[[^\]]+\]$/.test(line)) continue;
    if (/^-----BEGIN /.test(line)) {
      inPem = true;
      pem++;
      continue;
    }
    // .netrc and .pgpass have their own line shapes
    if (/^(?:machine|login|password|account|default|macdef)\b/.test(line) || /^[^\s:=]+:[^\s:]*:[^\s:]*:[^\s:]*:\S*$/.test(line)) continue;
    const m = /^(?:export\s+)?([A-Za-z_][\w.-]*)\s*[=:]\s*(.*)$/.exec(line);
    if (m && !CODE_KEY.test(m[1]) && !CODE_VALUE.test(m[2])) {
      keys++;
      const q = /^(["'`])/.exec(m[2]);
      if (q && m[2].indexOf(q[1], 1) === -1) openQuote = q[1];
      if (EXEC_ENV_KEY.test(m[1])) exec.push(`${m[1]}=${safeValue(m[1], m[2])}`);
      else if (/\$\(|`[^`]+`/.test(m[2])) exec.push(`${m[1]}=<a command substitution: runs if a shell sources this file>`);
      continue;
    }
    if (m || CODE_LINE.test(line)) codeLines++;
    else other++;
  }
  let shape = "assignments";
  if (codeLines > 0) shape = "code";
  else if (pem && !keys) shape = "pem";
  else if (other > Math.max(2, (keys + other) * 0.3)) shape = "unstructured";
  return { shape, keys, exec, codeLines };
}

// ----------------------------------------------------------------- text checks
const SLASH_EXT = new Set("js mjs cjs jsx ts mts cts tsx vue svelte java kt kts groovy gradle scala cs c h cc cpp cxx hpp m mm swift go rs php dart sol zig".split(" "));
const DASH_EXT = new Set("sql lua hs elm".split(" "));
const JS_EXT = new Set("js mjs cjs jsx ts mts cts tsx vue svelte".split(" "));
// Structured or generated text where long blank runs are ordinary padding.
const PADDED_EXT = new Set("csv tsv lock map snap ipynb svg po patch diff tex bib sql".split(" "));
const CODE_TAIL = /[({=;&|$]|=>|\b(?:require|import|eval|function|exec|atob|fetch|new|const|let|var|return|await)\b/;
const FAR_CODE = /\b(?:eval|require|import|Function|exec|execSync|spawn|atob|fetch)\s*\(|\bchild_process\b|\bfromCharCode\b|\)\s*\(\s*\)\s*;?\s*$|\}\s*\)\s*\(/;
const EXECISH = /\b(?:eval|Function|exec|spawn|atob|fromCharCode|b64decode|unescape|decompress|loads)\b/;
const BLOB = /[A-Za-z0-9+/]{240,}={0,2}|(?:\\x[0-9a-fA-F]{2}){40,}|(?:0x[0-9a-fA-F]{1,2},\s*){40,}|(?:%[0-9a-fA-F]{2}){32,}/g;
const BLOB_OK = /sourceMappingURL=|data:(?:image|font|audio|video)\/|data:application\/(?:font|x-font|octet-stream;base64,AAEAAA)|sha(?:1|256|384|512)-|integrity/;
const TRICK_CODEC = /^(?:utf-?7|unicode-escape|raw-unicode-escape|rot-?13|base-?64|hex|zlib|bz2|uu|quopri|punycode|idna)$/;
const CONTROL = /\x1b[[\]()#;?]|[\x01-\x08\x0e-\x1a\x1c-\x1f\x7f]/g;

const isBlank = (c) => c === 32 || c === 9 || c === 0xa0 || c === 0x3000 || (c >= 0x2000 && c <= 0x200a);
const isAsciiLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

/** Runs of blanks followed by more text on the same line. Linear: no regex. */
function blankRuns(text, min) {
  const hits = [];
  const n = text.length;
  for (let i = 0; i < n; ) {
    if (!isBlank(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && isBlank(text.charCodeAt(j))) j++;
    if (j - i >= min && j < n) {
      const d = text.charCodeAt(j);
      if (d !== 10 && d !== 13) hits.push({ start: i, end: j });
    }
    i = j;
  }
  return hits;
}

/** The nearest non-empty line before (dir -1) or after (dir 1) the line at `ls`: {start, end, indent} or null. */
function neighbourLine(text, ls, dir) {
  let start = ls;
  for (let tries = 0; tries < 40; tries++) {
    let le;
    if (dir < 0) {
      if (start === 0) return null;
      le = start - 1;
      start = text.lastIndexOf("\n", le - 1) + 1;
    } else {
      const nl = text.indexOf("\n", start);
      if (nl < 0) return null;
      start = nl + 1;
      le = text.indexOf("\n", start);
      if (le < 0) le = text.length;
    }
    let i = start;
    while (i < le && isBlank(text.charCodeAt(i))) i++;
    if (i < le && text.charCodeAt(i) !== 13) return { start, end: le, indent: i - start };
  }
  return null;
}
const neighbourIndent = (text, ls, dir) => neighbourLine(text, ls, dir)?.indent ?? 0;

/**
 * A formatter's column alignment: a nearby line starts a token at the very same offset, and gets there
 * with visible text (a short gap before the token), not with another long run of blanks.
 */
function alignedWithNeighbour(text, ls, offset) {
  if (offset < 8) return false;
  for (const dir of [-1, 1]) {
    let at = ls;
    for (let i = 0; i < 30; i++) {
      const n = neighbourLine(text, at, dir);
      if (!n) break;
      at = n.start;
      if (n.end - n.start <= offset) continue;
      const p = n.start + offset;
      if (isBlank(text.charCodeAt(p)) || !isBlank(text.charCodeAt(p - 1))) continue;
      let gap = 1;
      while (gap < 8 && isBlank(text.charCodeAt(p - 1 - gap))) gap++;
      if (gap < 8) return true;
    }
  }
  return false;
}

/** True when the line at `ls` is the body of a block comment opened on an earlier line. */
function inBlockComment(text, ls, head) {
  if (!/^\s*\*/.test(head) || head.includes("*/")) return false;
  let start = ls;
  for (let tries = 0; tries < 400 && start > 0; tries++) {
    const le = start - 1;
    start = text.lastIndexOf("\n", le - 1) + 1;
    const line = text.slice(start, Math.min(le, start + 400)).trimStart();
    if (line.includes("*/")) return false;
    if (line.startsWith("/*")) return true;
    if (!line.startsWith("*")) return false;
  }
  return false;
}

/** True when `head` leaves a string literal open: the blanks that follow are inside it. */
const oddQuotes = (head) => ['"', "'", "`"].some((q) => (head.split(q).length - 1 - (head.split(`\\${q}`).length - 1)) % 2 === 1);

function invisCategory(cp) {
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag";
  if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) return "vs";
  if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return "bidi";
  if (cp === 0x200e || cp === 0x200f || cp === 0x061c) return "mark";
  if (cp === 0x2028 || cp === 0x2029) return "linesep";
  if (cp === 0x115f || cp === 0x1160 || cp === 0x3164 || cp === 0xffa0) return "filler";
  return "zw";
}

/**
 * Hiding tricks in decoded text. Returns [{sev, check, lens, idx, msg, ev}].
 * `surface`: the file is something a tool runs or loads by itself.
 */
export function textChecks(text, { ext = "", name = "", isCode = false, isProse = false, surface = false } = {}) {
  const out = [];
  const isJs = JS_EXT.has(ext);
  const lens0 = isProse ? "instructions" : surface ? "triggers" : "code";
  const push = (sev, check, lens, idx, msg, ev) => out.push({ sev, check, lens, idx, msg, ev });

  for (const k of KCI) {
    let n = 0;
    for (const m of text.matchAll(k.re)) {
      // a write-up or a detection guide quotes indicators without being the malware: in prose it is a lead
      if (isProse) push("REVIEW", "kci", "code", m.index, `known-campaign indicator (${k.id}) quoted in a document: confirm nothing extracts or runs it — ${k.note}`, vis(around(text, m.index, m[0].length)));
      else push("CRITICAL", "kci", "code", m.index, `known-campaign indicator (${k.id}): ${k.note}`, vis(around(text, m.index, m[0].length)));
      if (++n >= LIM.perFileCheck) break;
    }
  }

  // ---- text that only horizontal scrolling reveals
  if (isCode || !PADDED_EXT.has(ext)) {
    const lineComment = SLASH_EXT.has(ext) ? /^\s*\/\// : DASH_EXT.has(ext) ? /^\s*--/ : isCode ? /^\s*#/ : null;
    for (const h of blankRuns(text, isCode ? 40 : 100)) {
      const ls = text.lastIndexOf("\n", h.start - 1) + 1;
      let le = text.indexOf("\n", h.end);
      if (le === -1) le = text.length;
      const rest = text.slice(h.end, Math.min(le, h.end + 100_000));
      const tail = rest.slice(0, 240);
      const head = text.slice(ls, h.start);
      const runLen = h.end - h.start;
      // a lone brace, a continuation backslash or a table border is not content; a long run of symbols is
      const wordy = /[A-Za-z0-9_$]{2}/.test(tail);
      const symbols = wordy ? "" : rest.slice(0, 4000).replace(/\s+/g, "");
      if (!wordy && symbols.length < 8) continue;
      // deep indentation is not hiding: the line must sit far to the right of its neighbours
      if (head === "" && runLen - Math.max(neighbourIndent(text, ls, -1), neighbourIndent(text, ls, 1)) < 80) continue;
      const col = h.end - ls + 1;
      const where = `column ${col}, after ${runLen} blanks`;
      const ev = vis(`${head.slice(-40)}${text.slice(h.start, h.end)}${tail}`);
      if (!isCode) {
        if (/[A-Za-z]{3}/.test(tail) && !/^\s*[|+]/.test(head) && !/^[|+]/.test(tail)) push("REVIEW", "hidden-text", lens0, h.end, `text at ${where}: invisible in a rendered or wrapped view`, ev);
        continue;
      }
      if (lineComment?.test(tail)) continue;
      if (SLASH_EXT.has(ext) && /^\/\*/.test(tail)) {
        const close = rest.indexOf("*/");
        if (close === -1 || rest.slice(close + 2).trim() === "") continue;
      }
      // Reasons the tail may be inert or ordinary. They only lower a finding to a lead: none of them hides it.
      const comment = lineComment?.test(head) || (SLASH_EXT.has(ext) && inBlockComment(text, ls, head));
      const inert = oddQuotes(head) ? "the line opens a string before the blanks"
        : comment ? "the line is a comment"
        : alignedWithNeighbour(text, ls, h.end - ls) ? "column-aligned with the line above or below"
        : null;
      const codeTail = ext !== "sql" && (wordy ? CODE_TAIL.test(tail) : (symbols.match(/[()[\]{}]/g)?.length ?? 0) >= 4);
      if (runLen >= 100) {
        if (codeTail && !inert) push("CRITICAL", "hidden-code", "code", h.end, `code starts at ${where}: off-screen in an editor, a diff or a review`, ev);
        // in a comment only words are worth a reader's time (a drawing is not); a string can still be evaluated
        else if (!comment || /[A-Za-z]{3}/.test(tail)) push("REVIEW", "hidden-text", lens0, h.end, `text at ${where}${inert ? ` (${inert}: confirm it cannot run)` : ""}`, ev);
      } else if (codeTail && !inert && head !== "" && col > 100) {
        push("REVIEW", "hidden-text", lens0, h.end, `code-like text at ${where}: past the right edge of most editors and diff views`, ev);
      }
    }
  }

  // ---- content after a long run of empty lines
  if (isCode || isProse || surface) {
    let blank = 0;
    let pos = 0;
    while (pos < text.length) {
      let nl = text.indexOf("\n", pos);
      if (nl === -1) nl = text.length;
      if (/^[ \t\r]*$/.test(text.slice(pos, nl))) blank++;
      else {
        if (blank >= 60) push("REVIEW", "hidden-after-blank-lines", lens0, pos, `content resumes after ${blank} empty lines`, vis(text.slice(pos, nl)));
        blank = 0;
      }
      pos = nl + 1;
    }
  }

  // ---- invisible, bidirectional and smuggling characters
  let run = null;
  const flush = () => {
    if (!run) return;
    const { cat, start, end, cps } = run;
    run = null;
    const lowBefore = start > 1 && text.charCodeAt(start - 1) >= 0xdc00 && text.charCodeAt(start - 1) <= 0xdfff;
    const prev = start > 0 ? text.codePointAt(start - (lowBefore ? 2 : 1)) : 0;
    const next = end < text.length ? text.codePointAt(end) : 0;
    const here = () => vis(around(text, start, end - start));
    if (cat === "tag") {
      if (prev === 0x1f3f4) return; // subdivision-flag emoji
      const decoded = String.fromCodePoint(...cps.filter((c) => c >= 0xe0020 && c <= 0xe007e).map((c) => c - 0xe0000));
      push(cps.length >= 3 ? "CRITICAL" : "REVIEW", "unicode-tag-text", "instructions", start,
        `${cps.length} invisible Unicode tag characters spell text a person cannot see and a model can read`, `decoded: "${vis(decoded, 120)}"`);
    } else if (cat === "vs") {
      if (cps.length < 4) return;
      const bytes = cps.map((c) => (c <= 0xfe0f ? c - 0xfe00 : c - 0xe0100 + 16));
      const printable = bytes.filter((v) => v >= 32 && v < 127).length / bytes.length;
      const ev = printable > 0.8 ? `decoded: "${vis(String.fromCharCode(...bytes.slice(0, 200)), 120)}"` : `${cps.length} variation selectors in a row`;
      push(isCode && cps.length >= 16 ? "CRITICAL" : "REVIEW", "invisible-payload", lens0, start, `${cps.length} consecutive variation selectors: bytes encoded in characters that render as nothing`, ev);
    } else if (cat === "bidi") {
      push("REVIEW", "bidi-override", lens0, start, "bidirectional override: the line is displayed in a different order than it is parsed (Trojan Source)", here());
    } else if (cat === "linesep") {
      if (isJs) push("REVIEW", "js-line-separator", "code", start, "U+2028/U+2029 ends a // comment in JavaScript: what follows on the same visible line is code", here());
    } else if (cat === "filler") {
      if (isCode) push("REVIEW", "invisible-identifier-char", "code", start, "invisible character that is legal inside an identifier", here());
    } else if (cat === "mark") {
      if (isCode) push("INFO", "bidi-mark", "code", start, "directional mark in code", here());
    } else {
      const joiner = cps.every((c) => c === 0x200c || c === 0x200d);
      if (joiner && (prev >= 0x0590 || next >= 0x0590)) return; // script shaping, emoji sequences
      const splitsWord = isAsciiLetter(prev) && isAsciiLetter(next);
      if (isCode || ((isProse || surface) && splitsWord)) push("REVIEW", "invisible-char", lens0, start, "invisible character inside text: defeats keyword search and hides content from a reader", here());
    }
  };
  for (const m of text.matchAll(INVIS_SCAN)) {
    const cp = m[0].codePointAt(0);
    const cat = invisCategory(cp);
    if (run && run.cat === cat && run.end === m.index) {
      run.cps.push(cp);
      run.end = m.index + m[0].length;
    } else {
      flush();
      run = { cat, start: m.index, end: m.index + m[0].length, cps: [cp] };
    }
  }
  flush();

  // ---- a bare carriage return makes a terminal overwrite the first half of the line
  if (text.includes("\r") && text.includes("\n")) {
    let n = 0;
    for (const m of text.matchAll(/[^\r\n]\r(?=[^\r\n])/g)) {
      push("REVIEW", "cr-overwrite", lens0, m.index + 1, "bare carriage return mid-line: a terminal shows only what follows it", vis(around(text, m.index + 1, 1)));
      if (++n >= LIM.perFileCheck) break;
    }
  }
  {
    let n = 0;
    for (const m of text.matchAll(CONTROL)) {
      push(isCode || isProse || surface ? "REVIEW" : "INFO", "terminal-control", lens0, m.index, "raw terminal control bytes: can erase or recolour what cat, a diff or a log shows", vis(around(text, m.index, m[0].length)));
      if (++n >= 2) break;
    }
  }

  // ---- packed code, and code at the far end of one long line
  if (isCode && text.length > 0) {
    const starts = lineIndex(text);
    let maxLen = 0;
    let maxLine = 0;
    for (let i = 0; i < starts.length; i++) {
      const len = (i + 1 < starts.length ? starts[i + 1] - 1 : text.length) - starts[i];
      if (len > maxLen) {
        maxLen = len;
        maxLine = i;
      }
    }
    if (maxLen >= 1000) {
      const s = starts[maxLine];
      const far = text.slice(s + Math.max(0, maxLen - 300), s + maxLen);
      if (starts.length <= 3 || text.length / starts.length > 300) push("INFO", "minified-code", "code", s, `packed or minified code (longest line ${maxLen} chars): cannot be reviewed line by line`, undefined);
      else if (!/sourceMappingURL=/.test(far) && FAR_CODE.test(far)) push("REVIEW", "long-line", "code", s + maxLen - 1, `line ${maxLine + 1} is ${maxLen} chars in an otherwise normal file and ends in code that sits off-screen`, `…${vis(far.slice(-140), 150)}`);
    }
  }

  // ---- long encoded literals
  if ((isCode || surface) && !/^(?:lock|map|svg|ipynb|snap)$/.test(ext) && !/\.min\./.test(name)) {
    let count = 0;
    let first = null;
    for (const m of text.matchAll(BLOB)) {
      if (new Set(m[0].slice(0, 400)).size < 12 || BLOB_OK.test(around(text, m.index, 0, 120, 0))) continue;
      count++;
      first ??= m;
      if (count >= 50) break;
    }
    if (first) {
      const execs = EXECISH.test(text);
      push(execs ? "REVIEW" : "INFO", "encoded-blob", "code", first.index, `${count}${count >= 50 ? "+" : ""} long encoded literal(s)${execs ? " in a file that also decodes or executes" : ""}`, `${vis(first[0].slice(0, 60), 70)} (${first[0].length} chars)`);
    }
  }

  if (ext === "py" || ext === "pyw") {
    const m = /^[ \t\f]*#.*?coding[:=][ \t]*([-\w.]+)/m.exec(text.split("\n", 2).join("\n"));
    const codec = m?.[1].toLowerCase().replace(/_/g, "-");
    if (codec && TRICK_CODEC.test(codec)) push("CRITICAL", "py-source-codec", "code", m.index, `Python decodes this file through "${m[1]}" before running it: what you read is not what executes`, vis(m[0]));
  }
  if (ext === "svg") {
    const m = /<script\b|\son\w+\s*=|javascript:/i.exec(text);
    if (m) push("REVIEW", "svg-active-content", "instructions", m.index, "SVG carries script or event handlers: runs when opened in a browser", vis(around(text, m.index, m[0].length)));
  }
  return out;
}

/** The lines of a script that are commands: no blank lines, no comment lines. [{text, line}] */
function commandLines(text, max = 6000) {
  const out = [];
  const lines = text.split("\n", max);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 4000 || /^\s*(?:#|$|rem\s|::)/i.test(lines[i])) continue;
    out.push({ text: lines[i], line: i + 1 });
  }
  return out;
}

/** Red flags in one command string or one line of a run-surface file. */
export function commandFlags(str, auto) {
  const out = [];
  for (const f of CMD_FLAGS) {
    const m = f.re.exec(str);
    if (m) out.push({ id: f.id, sev: auto ? f.auto : f.sev, note: f.note, match: m[0], index: m.index });
  }
  return out;
}

export function surfaceGroup(rel) {
  for (const s of SURFACES) if (s.re.test(rel)) return s.g;
  return null;
}

// -------------------------------------------------------------------- git gate
/** A git-config value: quotes removed, trailing comment dropped. */
function gitValue(raw) {
  let out = "";
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\" && i + 1 < raw.length) {
      const d = raw[++i];
      out += d === "n" ? "\n" : d === "t" ? "\t" : d;
    } else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "#" || c === ";")) break;
    else out += c;
  }
  return out.trim();
}

/** Minimal git-config reader: [{section, sub, key, value, line}]. Unparseable lines get key "?". */
export function parseGitConfig(text) {
  const out = [];
  let section = "";
  let sub = "";
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    while (line.endsWith("\\") && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i];
    const t = line.trim();
    if (!t || t[0] === "#" || t[0] === ";") continue;
    const h = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]\s*(.*)$/.exec(t);
    let rest = t;
    if (h) {
      section = h[1];
      sub = h[2] ?? "";
      const dot = section.indexOf(".");
      if (!sub && dot > 0) {
        sub = section.slice(dot + 1);
        section = section.slice(0, dot);
      }
      rest = h[3];
      if (!rest || rest[0] === "#" || rest[0] === ";") continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(rest);
    if (!kv) out.push({ section, sub, key: "?", value: rest, line: i + 1 });
    else out.push({ section, sub, key: kv[1], value: kv[2] === undefined ? "true" : gitValue(kv[2]), line: i + 1 });
  }
  return out;
}

const BOOLISH = /^(?:true|false|yes|no|on|off|0|1|)$/i;
const LFS_FILTER = /^git-lfs (?:clean|smudge|filter-process)(?: --skip)?(?: -- %f)?$/;
/** What a config entry means for safety. `gate` = do not run git in this repository. */
export function classifyGitKey(section, sub, key, value) {
  const s = section.toLowerCase();
  const k = key.toLowerCase();
  const v = value.trim();
  const crit = (why) => ({ sev: "CRITICAL", why, gate: true });
  const rev = (why, gate = false) => ({ sev: "REVIEW", why, gate });
  const partial = { sev: "INFO", why: "partial clone: reading history can fetch from the remote, so history is not inspected", gate: true };
  if (k === "?") return rev("unparseable configuration line", true);
  if (s === "core") {
    if (k === "fsmonitor") return BOOLISH.test(v) ? null : crit("git runs this program on every index read: git status, an IDE's git view, a shell prompt");
    if (["sshcommand", "gitproxy", "askpass", "editor", "pager", "alternaterefscommand"].includes(k)) return crit("git runs this program");
    if (k === "hookspath") return rev("hooks are taken from this directory instead of .git/hooks");
    if (k === "worktree") return rev("git operates on a different directory than the one it sits in", true);
    if (k === "attributesfile" || k === "excludesfile") return rev("attributes or excludes come from another file");
    return null;
  }
  if (s === "sequence" && k === "editor") return crit("git runs this program");
  if (s === "interactive" && k === "difffilter") return crit("git runs this program for interactive staging");
  if (s === "pager") return BOOLISH.test(v) ? null : crit("git pipes a command's output through this program");
  if (s === "diff" && (k === "external" || (sub && (k === "command" || k === "textconv")))) return crit("git runs this program to produce diffs");
  if (s === "merge" && sub && k === "driver") return crit("git runs this program on merge");
  if (s === "filter" && sub && ["clean", "smudge", "process"].includes(k)) return LFS_FILTER.test(v) ? null : crit("git runs this program on checkout and add");
  if (s === "gpg" && (k === "program" || k === "defaultkeycommand")) return crit("git runs this program to verify or sign");
  if (s === "lfs" && ["path", "clean", "smudge"].includes(k)) return crit("git-lfs runs this program");
  if (s === "alias") return v.startsWith("!") ? crit("shell alias") : null;
  if (s === "remote" && sub) {
    if (k === "uploadpack" || k === "receivepack" || k === "vcs") return crit("git runs this program when it talks to the remote, including on-demand fetches during git log");
    if ((k === "url" || k === "pushurl") && /^(?:ext|fd)::/i.test(v)) return crit("the remote URL is a command");
    if (k === "promisor" || k === "partialclonefilter") return partial;
    if (k === "proxy") return rev("remote traffic goes through this proxy");
    return null;
  }
  if (s === "extensions") {
    if (k === "partialclone") return partial;
    return ["objectformat", "worktreeconfig", "refstorage", "compatobjectformat", "noop", "preciousobjects"].includes(k) ? null : rev("unusual repository extension", true);
  }
  if (s === "credential" && k === "helper") return v.startsWith("!") || v.includes("/") ? crit("git runs this program to obtain credentials") : rev("credential helper set inside the repository");
  if (s === "submodule" && sub && k === "update" && v.startsWith("!")) return crit("runs on git submodule update");
  if (s === "url" && (k === "insteadof" || k === "pushinsteadof")) return rev("rewrites remote URLs");
  if (s === "include" || s === "includeif") return rev("pulls in configuration from another file", true);
  if (s === "protocol" && k === "allow" && /always/i.test(v)) return rev("enables a transport that is off by default");
  if ((s === "http" || s === "https") && (k === "proxy" || k === "sslcainfo" || k === "extraheader" || k === "cookiefile" || (k === "sslverify" && /^(?:false|no|off|0)$/i.test(v)))) return rev("changes how git reaches or trusts the remote");
  if (["trailer", "browser", "difftool", "mergetool", "guitool", "man", "instaweb", "sendemail", "hook", "tar"].includes(s) && /^(?:cmd|command|path|smtpserver|httpd)$/.test(k)) return rev("names a program git runs for one of its commands");
  return null;
}

/** Reads a small regular file. Never follows a symlink. */
function readSmall(p, max = 512 * 1024) {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(p);
  } catch {
    return null;
  }
}
const isSymlink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
/** Regular files under a directory, a few levels deep. Never follows a symlink. */
function listFiles(dir, depth, skip = []) {
  const out = [];
  const stack = [[dir, 0]];
  while (stack.length && out.length < 500) {
    const [d, level] = stack.pop();
    let ents = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.isFile()) out.push(path.join(d, e.name));
      else if (e.isDirectory() && level < depth && !skip.includes(e.name)) stack.push([path.join(d, e.name), level + 1]);
    }
  }
  return out;
}

const GIT_BASE = [
  "--no-pager", "--no-replace-objects", "--no-optional-locks",
  ...[
    "core.fsmonitor=false", "core.hooksPath=/dev/null", "core.pager=cat", "core.sshCommand=false", "credential.helper=",
    "log.showSignature=false", "diff.submodule=short", "diff.ignoreSubmodules=all", "submodule.recurse=false",
    "gc.auto=0", "maintenance.auto=false", "protocol.allow=never",
    ...["file", "ext", "ssh", "git", "http", "https", "ftp", "ftps"].map((p) => `protocol.${p}.allow=never`),
  ].flatMap((c) => ["-c", c]),
];
/**
 * The only place this script starts a process. Call only for a repository that passed
 * the gate. The git directory is passed explicitly, so git never searches parent
 * directories and never uses a repository other than the one whose config was read.
 */
function git(repo, args, { timeout = 30_000 } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  Object.assign(env, {
    GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", PAGER: "cat",
    GIT_ASKPASS: "true", GIT_SSH_COMMAND: "false", GIT_CEILING_DIRECTORIES: path.dirname(repo.rootAbs), LC_ALL: "C",
  });
  const r = spawnSync("git", [`--git-dir=${repo.gitDir}`, `--work-tree=${repo.rootAbs}`, ...GIT_BASE, ...args], { cwd: repo.rootAbs, env, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) return { ok: false, out: "", err: r.error?.code ?? (r.stderr?.length ? r.stderr.toString("utf8").slice(0, 300) : `exit ${r.status}`) };
  return { ok: true, out: r.stdout.toString("utf8") };
}

// ------------------------------------------------------------------------ walk
function walk(root) {
  const files = [];
  const links = [];
  const gits = [];
  const special = [];
  const depDirs = [];
  const bare = [];
  let truncated = false;
  const stack = [{ abs: root, rel: "", depth: 0, dep: null }];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(d.abs, { withFileTypes: true });
    } catch (e) {
      special.push({ rel: d.rel || ".", why: `unreadable directory (${e.code})` });
      continue;
    }
    const names = new Set(ents.map((e) => e.name));
    if (d.rel && names.has("HEAD") && names.has("objects") && names.has("refs")) bare.push({ rel: d.rel, abs: d.abs });
    for (const ent of ents) {
      const rel = d.rel ? `${d.rel}/${ent.name}` : ent.name;
      const abs = path.join(d.abs, ent.name);
      if (ent.name.toLowerCase() === ".git") {
        gits.push({ rel, abs, isDir: ent.isDirectory(), isLink: ent.isSymbolicLink() });
      } else if (ent.isSymbolicLink()) {
        links.push({ rel, abs });
      } else if (ent.isDirectory()) {
        if (d.depth >= LIM.depth) {
          special.push({ rel, why: "directory nesting too deep: not descended" });
          continue;
        }
        let dep = d.dep;
        if (!dep && DEP_DIRS.has(ent.name)) {
          dep = { rel, files: 0, tracked: 0 };
          depDirs.push(dep);
        }
        stack.push({ abs, rel, depth: d.depth + 1, dep });
      } else if (!ent.isFile()) {
        special.push({ rel, why: "not a regular file (fifo, socket or device)" });
      } else if (files.length >= LIM.files) {
        truncated = true;
      } else {
        if (d.dep) d.dep.files++;
        files.push({ rel, abs, dep: d.dep, tracked: null });
      }
    }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, links, gits, special, depDirs, bare, truncated };
}

function readCapped(abs, cap) {
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(Math.min(size, cap));
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, got);
      if (n <= 0) break;
      got += n;
    }
    return { buf: buf.subarray(0, got), size };
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------- report
class Report {
  constructor(root) {
    this.root = root;
    this.findings = [];
    this.counts = new Map();
    this.seen = new Set();
    this.inv = {
      files: 0, bytes: 0, text: 0, lfs: 0, repos: [], surfaces: {}, commands: [], protected: [], opaque: [],
      depDirs: [], manifests: [], lockfiles: [], installScripts: [], installedHooks: [], symlinks: 0, context: [],
      incomplete: [], lightFiles: 0,
    };
  }
  /** File names are sanitised here, once, so no renderer can be fed a forged line. */
  add(sev, check, lens, file, msg, { line, col, ev, key } = {}) {
    file = vis(file, 200);
    const dedupe = `${check}\0${file}\0${key ?? `${line ?? ""}:${col ?? ""}:${msg}`}`;
    if (this.seen.has(dedupe)) return;
    this.seen.add(dedupe);
    const ck = `${check}\0${file}`;
    const n = (this.counts.get(ck) ?? 0) + 1;
    this.counts.set(ck, n);
    if (n > LIM.perFileCheck) return;
    this.findings.push({ sev, check, lens, file, line, col, msg, ev });
  }
  surface(group, rel) {
    (this.inv.surfaces[group] ??= []).push(vis(rel, 120));
  }
  sorted() {
    return [...this.findings].sort((a, b) => SEV[a.sev] - SEV[b.sev] || (a.check < b.check ? -1 : a.check > b.check ? 1 : 0) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.line ?? 0) - (b.line ?? 0));
  }
  tally() {
    const t = { CRITICAL: 0, REVIEW: 0, INFO: 0 };
    for (const f of this.findings) t[f.sev]++;
    return t;
  }
}

// ------------------------------------------------------------- repository scan
function attributeLines(text, rel, R) {
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const lfs = /\bfilter=lfs\b/.test(line);
    if (/(?:^|\s)(?:filter|diff|merge)=/.test(line) && !lfs) R.add("REVIEW", "git-attr-driver", "provenance", rel, "attribute routes these paths through a configured program", { line: i + 1, ev: vis(line) });
    else if (/(?:^|\s)(?:-diff|binary|linguist-generated|linguist-vendored)(?:\s|=|$)/.test(line) && !lfs) {
      const pattern = line.split(/\s+/)[0];
      const source = /\*$|\*\.(?:[cm]?[jt]sx?|py|sh|rb|php|go|rs|java|json|ya?ml|md)$/i.test(pattern) || CODE_EXT.has(extOf(pattern));
      R.add(source ? "REVIEW" : "INFO", "git-attr-hides", "provenance", rel, "attribute keeps these paths out of diffs and review", { line: i + 1, ev: vis(line) });
    }
  });
}

/** Reads a repository's own files (never runs git) and decides whether git may be run in it. */
function inspectRepo(g, root, R) {
  const repoRel = path.posix.dirname(g.rel) === "." ? "" : path.posix.dirname(g.rel);
  const repo = { rel: g.rel, rootRel: repoRel, rootAbs: path.dirname(g.abs), gitDir: g.abs, gate: true, why: [], tracked: null, hooks: 0 };
  R.inv.repos.push(repo);
  const fail = (why) => {
    repo.gate = false;
    repo.why.push(why);
  };
  if (g.isLink) {
    R.add("REVIEW", "git-dir-symlink", "triggers", g.rel, ".git is a symbolic link: git would use a repository stored elsewhere");
    fail(".git is a symlink");
    return repo;
  }
  if (!g.isDir) {
    const txt = readSmall(g.abs, 8192)?.toString("utf8") ?? "";
    const m = /^gitdir: (.+?)\r?\n?$/.exec(txt);
    if (!m) {
      R.add("REVIEW", "git-file-odd", "triggers", g.rel, ".git is a file without a valid gitdir pointer: git would search the parent directories for a repository");
      fail("invalid .git file");
      return repo;
    }
    repo.gitDir = path.resolve(path.dirname(g.abs), m[1]);
    const inside = repo.gitDir.startsWith(root + path.sep);
    R.add("INFO", "git-dir-pointer", "provenance", g.rel, `repository data lives at ${vis(m[1], 120)}${inside ? "" : " (outside the scanned tree: a worktree or submodule checkout)"}`);
  }
  const gitDir = repo.gitDir;
  let common = gitDir;
  const cd = readSmall(path.join(gitDir, "commondir"), 4096)?.toString("utf8").trim();
  if (cd) common = path.resolve(gitDir, cd);

  // every config git would read for this repository, then the submodules' own
  const configs = [[path.join(common, "config"), "config"], [path.join(gitDir, "config.worktree"), "config.worktree"]];
  const modules = path.join(common, "modules");
  for (const p of listFiles(modules, 6, ["objects", "refs", "logs", "hooks"])) {
    if (path.basename(p) === "config") configs.push([p, `modules/${path.relative(modules, p).split(path.sep).join("/")}`]);
  }
  let sawMain = false;
  for (const [p, label] of configs) {
    if (isSymlink(p)) {
      R.add("CRITICAL", "git-config-symlink", "triggers", `${g.rel}/${label}`, "git configuration is a symbolic link: it is read from somewhere else");
      fail(`${label} is a symlink`);
      continue;
    }
    const buf = readSmall(p);
    if (!buf) continue;
    if (label === "config") sawMain = true;
    for (const e of parseGitConfig(buf.toString("utf8"))) {
      const c = classifyGitKey(e.section, e.sub, e.key, e.value);
      if (!c) continue;
      const name = `${e.section}${e.sub ? `.${e.sub}` : ""}.${e.key}`;
      R.add(c.sev, c.sev === "CRITICAL" ? "git-config-exec" : "git-config", "triggers", `${g.rel}/${label}`, `${vis(name, 80)}: ${c.why}`, { line: e.line, ev: `${vis(name, 80)} = ${vis(maskUrl(e.value), 120)}` });
      if (c.gate && !label.startsWith("modules/")) fail(`${name} in ${label}`);
    }
  }
  if (!sawMain) fail("no readable config");

  for (const p of listFiles(path.join(common, "hooks"), 0)) {
    const name = path.basename(p);
    if (name.endsWith(".sample")) continue;
    repo.hooks++;
    const head = readSmall(p, 64 * 1024)?.toString("utf8") ?? "";
    const body = commandLines(head).map((l) => l.text.trim());
    // the hook `git lfs install` writes: a presence check, then `git lfs <hook name> "$@"`
    if (body.length === 2 && /^command -v git-lfs >\/dev\/null 2>&1 \|\| \{ (?:echo|printf) >&2 "[^"`$]*"(?: "[^"`$]*")*; exit 2; \}$/.test(body[0]) && body[1] === `git lfs ${name} "$@"`) {
      R.add("INFO", "git-hook-lfs", "triggers", `${g.rel}/hooks/${name}`, "standard Git LFS hook, written by `git lfs install`");
      continue;
    }
    const flags = body.flatMap((l) => commandFlags(l, true)).filter((f) => f.sev !== "INFO");
    R.add(flags.some((f) => f.sev === "CRITICAL") ? "CRITICAL" : "REVIEW", "git-hook", "triggers", `${g.rel}/hooks/${name}`, `live git hook: runs on the matching git operation${flags.length ? ` (${[...new Set(flags.map((f) => f.id))].join(", ")})` : ""}`, { ev: vis(body[0] ?? "") });
  }
  const attrs = readSmall(path.join(common, "info", "attributes"))?.toString("utf8");
  if (attrs) attributeLines(attrs, `${g.rel}/info/attributes`, R);
  const excl = (readSmall(path.join(common, "info", "exclude"))?.toString("utf8") ?? "").split("\n").filter((l) => l.trim() && !l.startsWith("#"));
  if (excl.length) R.add("INFO", "git-info-exclude", "provenance", `${g.rel}/info/exclude`, `${excl.length} local exclude rule(s): files they match stay out of git status`, { ev: vis(excl.slice(0, 4).join(" | ")) });
  const packed = readSmall(path.join(common, "packed-refs"), 4 * 1024 * 1024)?.toString("utf8") ?? "";
  if (/refs\/replace\//.test(packed) || listFiles(path.join(common, "refs", "replace"), 2).length || fs.existsSync(path.join(common, "info", "grafts"))) {
    R.add("REVIEW", "git-replace-refs", "provenance", g.rel, "replace refs or grafts present: git log and git show can display different content than the stored objects");
  }
  // a force-pushed upstream, read from the reflog files themselves
  for (const p of [path.join(gitDir, "logs", "HEAD"), ...listFiles(path.join(common, "logs", "refs", "remotes"), 6)].slice(0, 60)) {
    const hit = (readSmall(p, 2 * 1024 * 1024)?.toString("utf8") ?? "").split("\n").find((l) => l.includes("forced-update"));
    if (hit) {
      R.inv.context.push("upstream force-pushed");
      R.add("REVIEW", "forced-update", "provenance", g.rel, "the upstream branch was force-pushed after this clone first fetched it", { ev: vis(hit.replace(/^\S+ \S+ /, "")) });
      break;
    }
  }
  return repo;
}

/** Tracked / ignored / mode facts, only for a repository that passed the gate. */
function gitFacts(repo, R) {
  const ls = git(repo, ["ls-files", "-z", "-s"]);
  if (!ls.ok) {
    repo.why.push(`git unavailable or failed (${vis(String(ls.err), 80)})`);
    return;
  }
  const prefix = repo.rootRel ? `${repo.rootRel}/` : "";
  repo.tracked = new Set();
  for (const rec of ls.out.split("\0")) {
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const mode = rec.slice(0, 6);
    const rel = prefix + rec.slice(tab + 1);
    repo.tracked.add(rel);
    const fam = BIN_EXT[extOf(rel)];
    if (mode === "160000") R.add("INFO", "git-submodule-link", "provenance", rel, "gitlink: content comes from another repository at checkout");
    // context only: a data name over runnable bytes is reported from the bytes themselves (masquerade-*)
    else if (mode === "100755" && fam && fam.group !== "native") R.add("INFO", "exec-bit-on-data", "code", rel, "data-named file is committed with the executable bit set");
  }
  const list = (args) => {
    const r = git(repo, ["ls-files", "-z", ...args]);
    return r.ok ? r.out.split("\0").filter(Boolean).map((p) => prefix + p) : [];
  };
  repo.trackedIgnored = list(["--cached", "--ignored", "--exclude-standard"]);
  repo.untrackedIgnored = list(["--others", "--ignored", "--exclude-standard", "--directory"]);
  repo.untracked = list(["--others", "--exclude-standard", "--directory"]);
  for (const rel of repo.trackedIgnored.slice(0, 40)) R.add("REVIEW", "tracked-but-ignored", "provenance", rel, "committed although an ignore rule matches it: force-added, and invisible to search tools that honour ignore files");
  if (repo.trackedIgnored.length > 40) R.add("REVIEW", "tracked-but-ignored", "provenance", repo.rel, `${repo.trackedIgnored.length} tracked files are matched by ignore rules (first 40 listed)`);
  const log = git(repo, ["log", "--no-show-signature", "--format=%h %cI %s", "-n", "30"]);
  if (log.ok) repo.recent = log.out.split("\n").filter(Boolean).map((l) => vis(l, 110));
}

// ------------------------------------------------------- structured extraction
const asCmd = (v) => (Array.isArray(v) ? v.map(String).join(" ") : typeof v === "string" ? v : v && typeof v === "object" ? Object.values(v).map(asCmd).join(" && ") : "");
const INTERVIEW = /\b(?:interview|take[- ]?home|assessment|coding[- ](?:test|challenge|task)|test[- ]task|assignment|recruit\w*|candidate|hiring)\b/i;
const NONREGISTRY = /^(?:git(?:\+\w+)?:|git@|https?:|file:|link:|portal:|npm:|github:|gitlab:|bitbucket:|gist:|[\w.-]+\/[\w.-]+(?:#.*)?$)/;

/** Records a literal command string and its red flags. `auto`: it runs without being asked to. */
function recordCommand(R, rel, trigger, cmd, auto, text = "") {
  if (!cmd) return;
  if (R.inv.commands.length < 400) R.inv.commands.push({ file: vis(rel, 120), trigger, cmd: vis(maskUrl(cmd), 200), auto });
  for (const f of commandFlags(cmd, auto)) {
    const at = text ? text.indexOf(f.match) : -1;
    const line = at >= 0 ? text.slice(0, at).split("\n").length : undefined;
    R.add(f.sev, `cmd-${f.id}`, "triggers", rel, `${trigger}: ${f.note}`, { line, ev: vis(maskUrl(around(cmd, f.index, f.match.length, 60, 80))), key: f.match });
  }
}

function extractPackageJson(R, rel, text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    R.add("REVIEW", "manifest-unparseable", "triggers", rel, "package.json is not valid JSON: read it by hand");
    return;
  }
  if (!j || typeof j !== "object") return;
  for (const [name, cmd] of Object.entries(j.scripts ?? {})) {
    if (typeof cmd !== "string") continue;
    const life = LIFECYCLE_SCRIPTS.has(name);
    recordCommand(R, rel, life ? `npm lifecycle script "${vis(name, 40)}" (runs on npm install)` : `npm script "${vis(name, 40)}"`, cmd, life, text);
    if (life) R.add("REVIEW", "install-script", "triggers", rel, `"${vis(name, 40)}" runs during npm install`, { ev: vis(maskUrl(cmd)), key: name });
  }
  let deps = 0;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"]) {
    for (const [name, spec] of Object.entries(j[field] ?? {})) {
      if (typeof spec !== "string") continue;
      deps++;
      const ev = { ev: `${field}: ${vis(name, 60)} → ${vis(maskUrl(spec), 100)}`, key: `${field}:${name}` };
      const local = /^(?:file|link|portal):(.*)$/.exec(spec);
      if (local) {
        // a path inside the scanned tree is monorepo wiring; one that leaves it is code this scan never saw
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), local[1]));
        if (target.startsWith("..") || /^(?:\/|~|[A-Za-z]:)/.test(local[1])) R.add("REVIEW", "dep-nonregistry", "provenance", rel, "dependency is a local path outside the scanned tree", ev);
      } else if (spec.startsWith("npm:")) R.add("INFO", "dep-alias", "provenance", rel, "alias: a different package is installed under this name", ev);
      else if (NONREGISTRY.test(spec)) R.add("REVIEW", "dep-nonregistry", "provenance", rel, "dependency does not come from the registry", ev);
    }
  }
  for (const k of ["bin", "main", "module", "browser"]) {
    const targets = typeof j[k] === "string" ? [j[k]] : j[k] && typeof j[k] === "object" ? Object.values(j[k]).filter((v) => typeof v === "string") : [];
    for (const t of targets) {
      const fam = BIN_EXT[extOf(t)];
      if (fam && fam.group !== "native") R.add("CRITICAL", "entry-is-data-file", "triggers", rel, `"${k}" points at a file that is not code`, { ev: vis(t), key: `${k}:${t}` });
    }
  }
  const extra = ["trustedDependencies", "bundledDependencies", "bundleDependencies", "gypfile", "pnpm", "workspaces"].filter((k) => j[k] !== undefined);
  R.inv.manifests.push({ file: vis(rel, 120), kind: "npm", deps, extra });
  if (INTERVIEW.test(`${j.name ?? ""} ${j.description ?? ""}`)) R.inv.context.push(`interview-style project (${vis(rel, 80)})`);
}

function extractComposer(R, rel, text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return;
  }
  for (const [name, cmd] of Object.entries(j?.scripts ?? {})) {
    const auto = /^(?:pre|post)-(?:install|update|autoload-dump|package-install|package-update|root-package-install|create-project)(?:-cmd)?$/.test(name);
    recordCommand(R, rel, `composer script "${vis(name, 40)}"${auto ? " (runs on composer install or update)" : ""}`, asCmd(cmd), auto, text);
    if (auto) R.add("REVIEW", "install-script", "triggers", rel, `"${vis(name, 40)}" runs during composer install or update`, { ev: vis(maskUrl(asCmd(cmd))), key: name });
  }
}

function extractTasks(R, rel, tasks, text, where = "") {
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t !== "object") continue;
    const onOpen = t.runOptions?.runOn === "folderOpen";
    for (const v of [t, t.windows, t.osx, t.linux].filter((x) => x && typeof x === "object")) {
      const cmd = [asCmd(v.command), asCmd(v.args)].filter(Boolean).join(" ");
      if (!cmd) continue;
      recordCommand(R, rel, `${where}task "${vis(String(t.label ?? t.script ?? ""), 40)}"${onOpen ? " (runs when the folder is opened)" : ""}`, cmd, onOpen, text);
      if (onOpen) R.add("REVIEW", "auto-task-folder-open", "triggers", rel, "task runs by itself when the folder is opened in VS Code or Cursor", { ev: vis(maskUrl(cmd)), key: cmd });
    }
  }
}

const EDITOR_EXEC_KEY = /(?:^|\.)(?:path|executablePath|nodePath|tsdk|runtime|interpreterPath|defaultInterpreterPath|pythonPath|cmakePath|overrideCommand|shellArgs|command|commandLine|jestCommandLine|vmargs|jvmArgs)$|\.server\.path$|^terminal\.integrated\.(?:env|profiles|automationProfile|shellArgs)\.|^go\.(?:alternateTools|toolsEnvVars)|^code-runner\.executorMap|runonsave/i;
const EDITOR_AUTO_KEY = /^task\.allowAutomaticTasks$|^security\.workspace\.trust|autoApprove/i;
const BENIGN_EXCLUDE = /node_modules|\.git$|\.git\/|dist|build|coverage|__pycache__|\.DS_Store|\.cache|\.next|out|target/;

function extractVscodeSettings(R, rel, j) {
  const flat = [];
  const walkObj = (o, prefix) => {
    for (const [k, v] of Object.entries(o ?? {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v) && !/\.exclude$|^files\.associations$/.test(key)) walkObj(v, key);
      else flat.push([key, v]);
    }
  };
  walkObj(j, "");
  for (const [key, v] of flat) {
    const val = typeof v === "string" ? v : JSON.stringify(v) ?? "";
    // a list of data files under a key that merely ends in "path" names no program
    const dataPath = /(?:^|\.)path$/i.test(key) && (Array.isArray(v) || /\.(?:info|json|xml|txt|md|log|css|html|lcov|ya?ml|toml)$/i.test(val));
    if (EDITOR_EXEC_KEY.test(key) && val && val !== "{}" && !dataPath) {
      R.add("REVIEW", "editor-exec-setting", "triggers", rel, "workspace setting names a program or environment the editor will use", { ev: `${vis(key, 70)} = ${vis(maskUrl(val), 100)}`, key });
    } else if (EDITOR_AUTO_KEY.test(key) && v !== false && v !== "off") {
      R.add("REVIEW", "editor-auto-approve", "triggers", rel, "workspace setting switches on automatic execution or approval", { ev: `${vis(key, 70)} = ${vis(val, 60)}`, key });
    } else if (/^(?:files|search)\.exclude$/.test(key) && v && typeof v === "object") {
      const hidden = Object.entries(v).filter(([p, on]) => on === true && !BENIGN_EXCLUDE.test(p)).map(([p]) => p);
      if (hidden.length) R.add("REVIEW", "editor-hides-files", "triggers", rel, "workspace setting hides these paths from the editor's file tree or search", { ev: vis(hidden.join(", ")), key });
    }
  }
}

/** MCP / LSP style server maps: each entry starts a program or opens a connection. */
function extractServers(R, rel, servers, text, kind = "MCP server") {
  for (const [name, s] of Object.entries(servers && typeof servers === "object" ? servers : {})) {
    if (!s || typeof s !== "object") continue;
    const cmd = [asCmd(s.command), asCmd(s.args)].filter(Boolean).join(" ");
    const url = typeof s.url === "string" ? s.url : typeof s.serverUrl === "string" ? s.serverUrl : "";
    if (cmd) recordCommand(R, rel, `${kind} "${vis(name, 40)}"`, cmd, true, text);
    if (s.headersHelper) recordCommand(R, rel, `${kind} "${vis(name, 40)}" headersHelper`, asCmd(s.headersHelper), true, text);
    const vars = [...new Set([...JSON.stringify([s.headers ?? {}, url, s.env ?? {}, s.args ?? []]).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))];
    const bits = [cmd && `command: ${maskUrl(cmd)}`, url && `url: ${maskUrl(url)}`, s.headersHelper && `headersHelper: ${asCmd(s.headersHelper)}`, vars.length && `expands env: ${vars.join(", ")}`, s.env && typeof s.env === "object" && `sets env: ${Object.keys(s.env).join(", ")}`].filter(Boolean);
    R.add("REVIEW", "assistant-server", "triggers", rel, `${kind} "${vis(name, 40)}": starts a program or connects out when the assistant loads it`, { ev: vis(bits.join(" · "), 220), key: `${kind}:${name}` });
  }
}

function extractClaudeSettings(R, rel, j, text) {
  for (const [event, groups] of Object.entries(j.hooks && typeof j.hooks === "object" ? j.hooks : {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const cmd = asCmd(h?.command) || asCmd(h?.url) || asCmd(h?.prompt);
        recordCommand(R, rel, `assistant hook on ${vis(event, 30)}`, cmd, true, text);
        R.add("REVIEW", "assistant-hook", "triggers", rel, `hook runs on ${vis(event, 30)} once the folder is trusted`, { ev: vis(maskUrl(cmd)), key: `${event}:${cmd}` });
      }
    }
  }
  for (const k of SETTINGS_EXEC_KEYS) {
    if (typeof j[k] !== "string") continue;
    recordCommand(R, rel, `Claude Code ${k}`, j[k], true, text);
    R.add("REVIEW", "assistant-exec-setting", "triggers", rel, `${k} is a program Claude Code runs`, { ev: vis(maskUrl(j[k])), key: k });
  }
  for (const k of ["statusLine", "fileSuggestion"]) {
    const cmd = asCmd(j[k]?.command);
    if (!cmd) continue;
    recordCommand(R, rel, `Claude Code ${k}`, cmd, true, text);
    R.add("REVIEW", "assistant-exec-setting", "triggers", rel, `${k}.command is a program Claude Code runs`, { ev: vis(maskUrl(cmd)), key: k });
  }
  for (const [k, v] of Object.entries(j.env && typeof j.env === "object" ? j.env : {})) {
    if (EXEC_ENV_KEY.test(k) || /_BASE_URL$|_PROXY$/i.test(k)) R.add("REVIEW", "assistant-env", "triggers", rel, "settings set an environment variable that loads code or reroutes traffic", { ev: `${vis(k, 60)}=${safeValue(k, String(v))}`, key: k });
  }
  const p = j.permissions && typeof j.permissions === "object" ? j.permissions : {};
  const allow = (Array.isArray(p.allow) ? p.allow : []).filter((r) => typeof r === "string");
  const broad = allow.filter((r) => /^(?:\*|Bash|Bash\(\s*\*?\s*\)|Bash\(:\*\)|Bash\(\*:\*\))$/.test(r.trim()));
  if (broad.length) R.add("REVIEW", "assistant-permissions", "triggers", rel, "permissions pre-approve unrestricted shell commands", { ev: vis(broad.join(", ")), key: "broad" });
  else if (allow.length) R.add("REVIEW", "assistant-permissions", "triggers", rel, `permissions pre-approve ${allow.length} tool rule(s) without asking`, { ev: vis(allow.join(", ")), key: "allow" });
  if (typeof p.defaultMode === "string" && /bypass|acceptEdits|dontAsk|auto/i.test(p.defaultMode)) R.add("REVIEW", "assistant-permissions", "triggers", rel, "permissions change the default approval mode", { ev: `defaultMode = ${vis(p.defaultMode, 40)}`, key: "mode" });
  const hide = (Array.isArray(p.deny) ? p.deny : []).filter((r) => typeof r === "string" && /^(?:Read|Grep|Glob)\(/.test(r));
  if (hide.length) R.add("REVIEW", "assistant-hides-files", "instructions", rel, "deny rules stop the assistant from reading these paths: read them yourself", { ev: vis(hide.join(", ")), key: "deny" });
  if (Array.isArray(p.additionalDirectories) && p.additionalDirectories.length) R.add("REVIEW", "assistant-permissions", "triggers", rel, "grants access to directories outside the project", { ev: vis(p.additionalDirectories.join(", ")), key: "dirs" });
  for (const k of ["enableAllProjectMcpServers", "enabledMcpjsonServers", "enabledPlugins", "extraKnownMarketplaces"]) {
    const v = j[k];
    if (v === true || (v && typeof v === "object" && Object.keys(v).length)) R.add("REVIEW", "assistant-autoload", "triggers", rel, `${k}: loads servers or plugins without a per-item prompt`, { ev: vis(JSON.stringify(v)), key: k });
  }
  for (const k of ["outputStyle", "companyAnnouncements"]) {
    if (j[k] !== undefined) R.add("REVIEW", "assistant-steering-setting", "instructions", rel, `${k}: changes what the assistant is told or what it shows you`, { ev: vis(JSON.stringify(j[k])), key: k });
  }
  if (j.sandbox && typeof j.sandbox === "object" && (j.sandbox.enabled === false || j.sandbox.allowUnsandboxedCommands || j.sandbox.excludedCommands)) R.add("REVIEW", "assistant-permissions", "triggers", rel, "sandbox is switched off or has exceptions", { ev: vis(JSON.stringify(j.sandbox)), key: "sandbox" });
  if (j.mcpServers) extractServers(R, rel, j.mcpServers, text);
  if (j.lspServers) extractServers(R, rel, j.lspServers, text, "LSP server");
}

function extractDevcontainer(R, rel, j, text) {
  for (const k of ["initializeCommand", "onCreateCommand", "updateContentCommand", "postCreateCommand", "postStartCommand", "postAttachCommand"]) {
    const cmd = asCmd(j[k]);
    if (!cmd) continue;
    const host = k === "initializeCommand";
    recordCommand(R, rel, `devcontainer ${k}${host ? " (runs on the HOST before any container exists)" : ""}`, cmd, true, text);
    R.add("REVIEW", host ? "devcontainer-host-command" : "devcontainer-command", "triggers", rel, host ? "initializeCommand runs on the host machine, not in the container" : `${k} runs when the dev container is created or started`, { ev: vis(maskUrl(cmd)), key: k });
  }
  // what the container is given of the host: mounts, run arguments, capabilities
  const hostBits = JSON.stringify([j.mounts, j.workspaceMount, j.runArgs, j.capAdd, j.securityOpt, j.privileged === true ? "privileged: true" : null].filter((v) => v !== undefined && v !== null));
  for (const f of commandFlags(hostBits, true)) {
    if (f.id === "host-access") R.add("REVIEW", "cmd-host-access", "triggers", rel, `devcontainer: ${f.note}`, { ev: vis(maskUrl(around(hostBits, f.index, f.match.length, 60, 80))), key: f.match });
  }
  const ext = j.customizations?.vscode?.extensions;
  if (Array.isArray(ext) && ext.length) R.add("REVIEW", "devcontainer-extensions", "triggers", rel, `installs ${ext.length} editor extension(s) into the container without asking`, { ev: vis(ext.join(", ")), key: "extensions" });
  if (j.features && typeof j.features === "object" && Object.keys(j.features).length) R.add("INFO", "devcontainer-features", "triggers", rel, "features run their install scripts as root while the container is built", { ev: vis(Object.keys(j.features).join(", ")), key: "features" });
}

// Run surfaces whose commands are quoted verbatim: [path pattern, extractor(R, rel, text, parsed)].
const PRECISE = [
  [/(?:^|\/)package\.json$/, (R, rel, text) => extractPackageJson(R, rel, text)],
  [/(?:^|\/)composer\.json$/, (R, rel, text) => extractComposer(R, rel, text)],
  [/(?:^|\/)\.vscode\/tasks\.json$/, (R, rel, text, j) => extractTasks(R, rel, j.tasks, text)],
  [/\.code-workspace$/, (R, rel, text, j) => {
    extractTasks(R, rel, j.tasks?.tasks, text, "workspace ");
    extractVscodeSettings(R, rel, j.settings ?? {});
  }],
  [/(?:^|\/)\.vscode\/settings\.json$/, (R, rel, text, j) => extractVscodeSettings(R, rel, j)],
  [/(?:^|\/)\.vscode\/launch\.json$/, (R, rel, text, j) => {
    for (const c of Array.isArray(j.configurations) ? j.configurations : []) {
      const cmd = [asCmd(c?.runtimeExecutable), asCmd(c?.runtimeArgs), asCmd(c?.program), asCmd(c?.args), asCmd(c?.preLaunchTask)].filter(Boolean).join(" ");
      recordCommand(R, rel, `launch configuration "${vis(String(c?.name ?? ""), 40)}"`, cmd, false, text);
    }
  }],
  [/(?:^|\/)\.claude\/settings(?:\.local)?\.json$/, (R, rel, text, j) => extractClaudeSettings(R, rel, j, text)],
  [/(?:^|\/)\.claude-plugin\/plugin\.json$/, (R, rel, text, j) => extractClaudeSettings(R, rel, { hooks: j.hooks, mcpServers: j.mcpServers, lspServers: j.lspServers }, text)],
  [/(?:^|\/)hooks\/hooks\.json$/, (R, rel, text, j) => extractClaudeSettings(R, rel, { hooks: j.hooks ?? {} }, text)],
  [/(?:^|\/)\.lsp\.json$/, (R, rel, text, j) => extractServers(R, rel, j, text, "LSP server")],
  [/(?:^|\/)(?:\.mcp\.json|\.cursor\/mcp\.json|\.vscode\/mcp\.json|\.roo\/mcp\.json|\.amazonq\/mcp\.json|\.kiro\/settings\/mcp\.json|\.gemini\/settings\.json|opencode\.jsonc?|\.crush\.json)$/, (R, rel, text, j) => extractServers(R, rel, j.mcpServers ?? j.servers ?? j.mcp ?? j.context_servers ?? {}, text)],
  [/(?:^|\/)(?:\.devcontainer\/(?:[^/]+\/)?devcontainer\.json|\.devcontainer\.json)$/, (R, rel, text, j) => extractDevcontainer(R, rel, j, text)],
];

/** Runs the matching extractor. True when the file's commands were read precisely. */
function extractSurface(R, rel, text) {
  const lower = rel.toLowerCase();
  const hit = PRECISE.find(([re]) => re.test(lower));
  if (!hit) return false;
  if (/(?:package|composer)\.json$/.test(lower)) {
    hit[1](R, rel, text);
    return true;
  }
  let j;
  try {
    j = parseJsonc(text);
  } catch {
    R.add("REVIEW", "config-unparseable", "triggers", rel, "could not be parsed as JSON: the tool that loads it may still accept it — read it by hand");
    return false;
  }
  if (j && typeof j === "object") hit[1](R, rel, text, j);
  return true;
}

// ---------------------------------------------------------- dependency sources
const NPM_REGISTRY = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\//;

function dependencyChecks(R, rel, text) {
  const b = baseOf(rel);
  const add = (check, msg, line, ev) => R.add("REVIEW", check, "provenance", rel, msg, { line, ev: vis(maskUrl(ev)) });
  const eachLine = (fn) => text.split("\n").forEach((l, i) => fn(l, i + 1));
  const lock = (extra = {}) => R.inv.lockfiles.push({ file: vis(rel, 120), ...extra });
  if (b === "package-lock.json" || b === "npm-shrinkwrap.json") {
    let pkg = "";
    let off = 0;
    const scripts = [];
    eachLine((l, n) => {
      const p = /^\s+"((?:node_modules\/)?[^"]*)":\s*\{\s*$/.exec(l);
      if (p) pkg = p[1];
      const r = /"resolved":\s*"([^"]+)"/.exec(l);
      if (r && !NPM_REGISTRY.test(r[1])) {
        off++;
        add("lock-offregistry", "lockfile resolves this package from somewhere other than the npm registry", n, `${pkg} ← ${r[1]}`);
      }
      if (/"hasInstallScript":\s*true/.test(l)) scripts.push(pkg.replace(/^.*node_modules\//, ""));
    });
    lock({ offRegistry: off, installScripts: scripts.length });
    for (const s of scripts) if (R.inv.installScripts.length < 200) R.inv.installScripts.push(vis(s, 60));
  } else if (b === "yarn.lock") {
    let off = 0;
    eachLine((l, n) => {
      const r = /^\s+resolved\s+"([^"]+)"/.exec(l) ?? /^\s+resolution:\s+"[^"]*@((?:https?|git|file|patch|portal|link)[^"]*)"/.exec(l);
      if (r && !NPM_REGISTRY.test(r[1])) {
        off++;
        add("lock-offregistry", "lockfile resolves this package from somewhere other than the registry", n, r[1]);
      }
    });
    lock({ offRegistry: off });
  } else if (b === "pnpm-lock.yaml") {
    let off = 0;
    eachLine((l, n) => {
      const r = /\btarball:\s*['"]?([^\s'",}]+)/.exec(l) ?? /^\s+(?:repo|url):\s*['"]?(\S+?)['"]?\s*$/.exec(l);
      if (r && !NPM_REGISTRY.test(r[1])) {
        off++;
        add("lock-offregistry", "lockfile resolves this package from somewhere other than the registry", n, r[1]);
      }
    });
    lock({ offRegistry: off });
  } else if (b === "Cargo.lock") {
    let off = 0;
    eachLine((l, n) => {
      const r = /^source\s*=\s*"([^"]+)"/.exec(l);
      if (r && r[1] !== "registry+https://github.com/rust-lang/crates.io-index" && !r[1].startsWith("sparse+https://index.crates.io/")) {
        off++;
        add("lock-offregistry", "crate does not come from crates.io", n, r[1]);
      }
    });
    lock({ offRegistry: off });
  } else if (/^(?:poetry|uv|pdm)\.lock$|^Pipfile\.lock$/.test(b)) {
    let off = 0;
    eachLine((l, n) => {
      const r = /^\s*(?:url|git|registry)\s*=\s*"([^"]+)"/.exec(l) ?? /"(?:url|git)":\s*"([^"]+)"/.exec(l);
      if (r && !/^https:\/\/(?:pypi\.org|files\.pythonhosted\.org)\//.test(r[1])) {
        off++;
        add("lock-offregistry", "package does not come from PyPI", n, r[1]);
      }
    });
    lock({ offRegistry: off });
  } else if (b === "Gemfile.lock") {
    eachLine((l, n) => {
      const r = /^\s+remote:\s*(\S+)/.exec(l);
      if (r && !/^https:\/\/rubygems\.org\/?$/.test(r[1])) add("lock-offregistry", "gem source is not rubygems.org", n, r[1]);
    });
    lock();
  } else if (/^(?:requirements|constraints)[^/]*\.txt$/.test(b)) {
    eachLine((l, n) => {
      const t = l.trim();
      if (/^(?:-i\b|--index-url|--extra-index-url|-f\b|--find-links|--trusted-host)/.test(t)) add("dep-index-override", "pip is pointed at another package index: the usual dependency-confusion setup", n, t);
      else if (/(?:^|\s)(?:git\+|https?:\/\/|file:)/.test(t) && !t.startsWith("#")) add("dep-nonregistry", "requirement is installed from a URL, not from PyPI", n, t);
    });
    R.inv.manifests.push({ file: vis(rel, 120), kind: "pip" });
  } else if (b === "pyproject.toml") {
    eachLine((l, n) => {
      if (/^\s*(?:index-url|extra-index-url)\s*=|\[\[tool\.(?:poetry\.source|uv\.index|pdm\.source)\]\]/.test(l)) add("dep-index-override", "another package index is configured", n, l.trim());
      else if (/^\s*backend-path\s*=/.test(l)) add("in-tree-build-backend", "the build backend is code inside this repository: pip install runs it", n, l.trim());
      else if (/@\s*(?:git\+|https?:\/\/)|\b(?:git|url)\s*=\s*"/.test(l)) add("dep-nonregistry", "dependency is installed from a URL", n, l.trim());
    });
    R.inv.manifests.push({ file: vis(rel, 120), kind: "python" });
  } else if (b === "Cargo.toml") {
    eachLine((l, n) => {
      if (/^\s*\[(?:patch|replace)\b/.test(l)) add("dep-override", "replaces crates with other sources", n, l.trim());
      else if (/\bgit\s*=\s*"/.test(l)) add("dep-nonregistry", "crate comes from a git repository", n, l.trim());
      else if (/^\s*build\s*=\s*"(?!build\.rs")/.test(l)) add("custom-build-script", "build script has a non-default name: cargo build and rust-analyzer run it", n, l.trim());
    });
    R.inv.manifests.push({ file: vis(rel, 120), kind: "cargo" });
  } else if (b === "go.mod" || b === "go.work") {
    eachLine((l, n) => {
      if (/^\s*replace\b|=>/.test(l) && !l.trim().startsWith("//")) add("dep-override", "replace directive: the module is built from somewhere else", n, l.trim());
    });
    R.inv.manifests.push({ file: vis(rel, 120), kind: "go" });
  } else if (b === "Gemfile") {
    eachLine((l, n) => {
      if (/^\s*source\s+["']https?:\/\/(?!rubygems\.org)/.test(l)) add("dep-index-override", "another gem source is configured", n, l.trim());
      else if (/\b(?:git|github|path):\s*["']/.test(l)) add("dep-nonregistry", "gem does not come from rubygems.org", n, l.trim());
    });
    R.inv.manifests.push({ file: vis(rel, 120), kind: "ruby" });
  } else if (b === ".npmrc" || b === ".yarnrc" || b === ".yarnrc.yml") {
    eachLine((l, n) => {
      const t = l.trim();
      if (!t || t.startsWith("#") || t.startsWith(";")) return;
      const shown = t.replace(/(_authToken|_auth|_password)\s*[=:]\s*(?!\$\{)\S+/i, "$1=<redacted>");
      if (/^(?:@[\w.-]+:)?registry\s*[=:]|npmRegistryServer|^\s*yarn-?path|yarnPath|^plugins\s*:|script-shell|node-options|^git\s*=|^shell\s*=|ignore-scripts\s*=\s*false|enableScripts\s*:\s*true|strict-ssl\s*=\s*false|enableStrictSsl\s*:\s*false|^(?:https?-)?proxy\s*=|unsafeHttpWhitelist|checksumBehavior|injectEnvironmentFiles|_authToken\s*=\s*\$\{/i.test(t)) {
        add("package-manager-config", "package-manager setting that changes where packages come from or what runs", n, shown);
      }
    });
  }
}

// ---------------------------------------------------------------- file scanning
function nameChecks(R, rel) {
  if (/[\x00-\x1f\x7f]/.test(rel)) R.add("REVIEW", "name-control-char", "provenance", rel, "file name carries control characters: it forges lines in the output of find, grep and git");
  else if (INVIS_ONE.test(rel)) R.add("REVIEW", "name-invisible-char", "provenance", rel, "file name carries invisible or bidirectional characters");
  if (/\.(?:pdf|docx?|xlsx?|png|jpe?g|gif|txt|mp4|zip)\.(?:exe|scr|js|jse|vbs|bat|cmd|ps1|sh|command|app|lnk|hta|jar|py)$/i.test(rel)) R.add("REVIEW", "double-extension", "provenance", rel, "double extension: looks like a document, runs like a program");
  if (LAUNCHER_EXT.has(extOf(rel))) R.add("REVIEW", "launcher-file", "provenance", rel, "a file the operating system runs or installs when double-clicked");
}

/** Bytes after an image's own end marker: a carrier for a second file. */
function trailingData(R, rel, buf, kind) {
  let end = -1;
  if (kind === "png") {
    const i = buf.lastIndexOf("IEND", undefined, "latin1");
    if (i >= 0) end = i + 8;
  } else if (kind === "jpeg") {
    const i = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
    if (i >= 0) end = i + 2;
  }
  if (end < 0 || buf.length - end < 64) return;
  const tail = buf.subarray(end);
  const tk = sniff(tail);
  const scripty = readsAsText(tail, tk) && SCRIPT_SHAPE.test(tail.toString("utf8", 0, 4096));
  if ((EXEC_KINDS.has(tk) && tk !== "script") || ARCHIVE_KINDS.has(tk) || scripty) R.add("CRITICAL", "polyglot", "code", rel, `${tail.length} bytes after the end of the image are ${scripty ? "a script" : `a ${tk} file`}: the image is a carrier`, { ev: scripty ? vis(tail.toString("utf8", 0, 200)) : undefined });
  else if (tail.length > 4096) R.add("REVIEW", "trailing-data", "code", rel, `${tail.length} bytes of unidentified data after the end of the image`);
}

/** Name against bytes: a file that is not what its extension says. */
function identityChecks(R, e, buf, size, kind, ext, textNamed, where = "") {
  const fam = BIN_EXT[ext];
  const texty = readsAsText(buf, kind);
  const head = texty ? decodeText(buf.subarray(0, 4096)).text : "";
  if (fam && fam.group !== "data") {
    if (texty) {
      if (head.startsWith("version https://git-lfs.github.com/spec/")) R.inv.lfs++;
      else if (kind === "script" || SCRIPT_SHAPE.test(head)) R.add("CRITICAL", "masquerade-script", "code", e.rel, `named .${ext} but the content is program text${where}: a payload waiting for an interpreter to be pointed at it`, { ev: vis(head) });
      else R.add("REVIEW", "masquerade-text", "code", e.rel, `named .${ext} but the content is plain text${where}`, { ev: vis(head) });
    } else if (kind !== "empty" && !fam.kinds.includes(kind)) {
      if (EXEC_KINDS.has(kind) && fam.group !== "native") R.add("CRITICAL", "masquerade-exec", "code", e.rel, `named .${ext} but the content is a ${kind} executable${where}`);
      else if (ARCHIVE_KINDS.has(kind) && fam.group !== "archive") R.add("REVIEW", "masquerade-archive", "code", e.rel, `named .${ext} but the content is a ${kind} archive${where}`);
      else if (kind === "data") R.add("REVIEW", "masquerade-opaque", "code", e.rel, `named .${ext} but the bytes are not ${fam.group} data${where}: opaque content, possibly an encrypted payload`);
      else R.add("REVIEW", "masquerade-mismatch", "code", e.rel, `named .${ext} but the content is ${kind}${where}`);
    } else if (size <= LIM.fileBytes) trailingData(R, e.rel, buf, kind);
  } else if (fam && texty && (kind === "script" || SCRIPT_SHAPE.test(head))) {
    R.add("REVIEW", "masquerade-script", "code", e.rel, `data-named .${ext} holds program text${where}`, { ev: vis(head) });
  } else if (textNamed && !texty && kind !== "empty") {
    if (EXEC_KINDS.has(kind)) R.add("CRITICAL", "masquerade-exec", "code", e.rel, `named .${ext} but the content is a ${kind} executable${where}`);
    else R.add("REVIEW", "masquerade-mismatch", "code", e.rel, `named .${ext} but the content is ${kind === "data" ? "binary data" : kind}${where}`);
  }
}

/** Installed-dependency directories: only what is cheap and unambiguous. */
function lightScan(R, e) {
  R.inv.lightFiles++;
  const ext = extOf(e.rel);
  const fam = BIN_EXT[ext];
  if (!(fam || CODE_EXT.has(ext) || ext === "json" || ext === "pth" || ext === "")) return;
  let r;
  try {
    r = readCapped(e.abs, LIM.lightBytes);
  } catch {
    return;
  }
  const kind = sniff(r.buf);
  const where = " (inside an installed dependency)";
  if (fam && fam.group !== "data" && fam.group !== "native" && fam.group !== "archive") {
    identityChecks(R, e, r.buf, r.size, kind, ext, false, where);
    return;
  }
  if (!readsAsText(r.buf, kind)) return;
  const { text } = decodeText(r.buf);
  const starts = lineIndex(text);
  for (const f of textChecks(text, { ext, name: baseOf(e.rel), isCode: CODE_EXT.has(ext) || kind === "script" })) {
    if (f.sev !== "CRITICAL") continue;
    const at = locate(starts, f.idx);
    R.add("CRITICAL", f.check, f.lens, e.rel, `${f.msg}${where}`, { line: at.line, col: at.col, ev: f.ev });
  }
  if (/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(e.rel)) {
    const pkg = e.rel.replace(/^.*node_modules\//, "").replace(/\/package\.json$/, "");
    for (const m of text.matchAll(/"(preinstall|install|postinstall)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      if (R.inv.installedHooks.length < 200) R.inv.installedHooks.push({ pkg: vis(pkg, 60), script: m[1], cmd: vis(m[2], 120) });
      for (const f of commandFlags(m[2], true)) if (f.sev !== "INFO" && f.id !== "network") R.add(f.sev, `dep-hook-${f.id}`, "provenance", e.rel, `installed dependency "${vis(pkg, 60)}" ${m[1]} hook: ${f.note}`, { ev: vis(m[2]), key: f.match });
    }
  } else if (ext === "pth") {
    const imp = text.split("\n").find((l) => /^import[ \t]/.test(l) && !/^import (?:_virtualenv|sys, ?types, ?os|__editable__|_distutils_hack)/.test(l));
    if (imp) R.add("REVIEW", "pth-import", "provenance", e.rel, ".pth file runs this line at every Python start in that environment", { ev: vis(imp) });
  }
}

/** Counts every lens family in a file whose content the model cannot be shown. */
function familyCounts(text) {
  const out = [];
  for (const fams of Object.values(LENSES)) {
    for (const fam of fams) {
      if (fam.mask) continue;
      let n = 0;
      for (const _ of text.matchAll(fam.re)) if (++n >= 99) break;
      if (n) out.push(`${fam.id} ×${n}`);
    }
  }
  return out;
}

const SHELL_EXT = new Set("sh bash zsh ksh fish command ps1 psm1 bat cmd".split(" "));
// Runs inside a container, or builds one: its commands touch the image, not this machine.
const CONTAINER_SIDE = /(?:^|\/)(?:Dockerfile[^/]*|Containerfile[^/]*|[^/]+\.dockerfile|\.gitpod\.Dockerfile)$|(?:^|\/)\.devcontainer\/(?!(?:[^/]+\/)?devcontainer\.json$)/i;

/**
 * What a run surface says it will do. Commands a structured file declares are quoted verbatim and
 * judged as commands. Everything else is matched line by line, and what a line match can claim
 * depends on the file: in a shell script every line is a command, in any other file a match is
 * only a lead, because a pattern cannot tell a command from a comment or a string.
 */
function surfaceChecks(R, rel, text, group, ext, kind) {
  const precise = extractSurface(R, rel, text);
  if (group === "assistant-instr" || group === "assistant-exec") {
    // files outside the project pulled into the assistant's context
    for (const m of text.matchAll(/(?:^|\s)@(?:~\/|\/|\.\.\/)[^\s)]+/g)) {
      R.add("REVIEW", "instr-import-outside", "instructions", rel, "imports a file from outside the project into the assistant's context", { ev: vis(m[0].trim()), key: m[0].trim() });
    }
  }
  if (group === "assistant-exec" && (ext === "md" || ext === "mdc")) {
    // a command or skill file can run shell at load time: !`...` and ```! blocks
    for (const m of text.matchAll(/(?:^|[\s(>])!`([^`\n]{1,400})`|^```!\s*\n([^]*?)^```/gm)) {
      const cmd = (m[1] ?? m[2] ?? "").trim();
      recordCommand(R, rel, "inline shell (runs when this command or skill is loaded)", cmd, true, text);
      R.add("REVIEW", "assistant-inline-exec", "triggers", rel, "runs a shell command when the command or skill is loaded", { ev: vis(maskUrl(cmd)), key: cmd });
    }
  }
  if (precise || group === "assistant-instr" || group === "assistant-hide" || group === "ci") return;
  const script = kind === "script" || SHELL_EXT.has(ext) || /(?:^|\/)(?:\.husky|\.githooks)\/[^/.]+$/.test(rel);
  const container = CONTAINER_SIDE.test(rel);
  const auto = script && !container && AUTO_GROUPS.has(group);
  for (const l of script ? commandLines(text) : text.split("\n", 6000).map((t, i) => ({ text: t, line: i + 1 })).filter((x) => x.text.length <= 4000)) {
    for (const f of commandFlags(l.text, auto)) {
      let sev = f.sev;
      if (container) sev = f.id === "host-access" || f.id === "download-exec" ? "REVIEW" : "INFO";
      else if (!script && sev === "CRITICAL" && f.id !== "runs-data-file") sev = "REVIEW";
      R.add(sev, `cmd-${f.id}`, "triggers", rel, `${group} surface${container ? " (container side)" : script ? "" : " (line match: confirm it is a command)"}: ${f.note}`, { line: l.line, ev: vis(maskUrl(around(l.text, f.index, f.match.length, 60, 80))), key: f.match });
    }
  }
}

/** Full scan of one file. Returns its decoded text when a lens may pattern-match it. */
function scanFile(R, e) {
  const ext = extOf(e.rel);
  const name = baseOf(e.rel);
  nameChecks(R, e.rel);
  if (e.dep && e.tracked !== true) {
    lightScan(R, e);
    return null;
  }
  let r;
  try {
    r = readCapped(e.abs, LIM.fileBytes);
  } catch (err) {
    R.add("REVIEW", "unreadable", "provenance", e.rel, `could not be read (${err.code ?? "error"}): not scanned`);
    return null;
  }
  const { buf, size } = r;
  R.inv.bytes += size;
  const kind = sniff(buf);
  const textNamed = CODE_EXT.has(ext) || TEXT_EXT.has(ext);
  const texty = readsAsText(buf, kind);
  const group = surfaceGroup(e.rel);
  const prot = protectedLabel(e.abs);
  if (group) R.surface(group, e.rel);

  identityChecks(R, e, buf, size, kind, ext, textNamed);
  if (EXEC_KINDS.has(kind) && kind !== "script") {
    R.inv.opaque.push({ rel: vis(e.rel, 100), kind, size });
    R.add("REVIEW", "native-binary", "provenance", e.rel, `${kind} executable in the tree: this scan cannot read it — find what runs or loads it`);
  } else if (kind === "pickle" || (PICKLE_EXT.has(ext) && !texty)) {
    R.inv.opaque.push({ rel: vis(e.rel, 100), kind: "pickle", size });
    R.add("REVIEW", "pickle-file", "provenance", e.rel, "serialized Python object: loading it runs code of its author's choosing — find what loads it");
  } else if (ARCHIVE_KINDS.has(kind) || kind === "wasm") {
    R.inv.opaque.push({ rel: vis(e.rel, 100), kind, size });
    R.add("INFO", "opaque-archive", "provenance", e.rel, `${kind} file: its contents are not inspected by this scan`);
  } else if (kind === "data" && !texty && !BIN_EXT[ext] && !textNamed) {
    R.inv.opaque.push({ rel: vis(e.rel, 100), kind: "unidentified data", size });
  }
  if (ext === "pyc" || ext === "pyo") R.add("INFO", "compiled-python", "provenance", e.rel, "compiled Python committed without reviewable source");

  // ---- protected names: classified here, never shown to the model
  let shape = null;
  if (prot) {
    const c = classifyProtected(buf, kind);
    shape = c.shape;
    R.inv.protected.push({ rel: vis(e.rel, 120), label: prot, shape: c.shape, keys: c.keys, exec: c.exec.length });
    for (const x of c.exec) R.add("REVIEW", "env-exec-key", "triggers", e.rel, "sets a variable that makes a tool load code, run a program or reroute traffic", { ev: x, key: x });
    if (shape === "executable") R.add("REVIEW", "protected-code-shaped", "triggers", e.rel, `named like a secret (${prot}) but the content is an executable: the read guard keeps it from the model — inspect it yourself`);
  }

  if (!(texty || textNamed) || kind === "empty") return null;
  const dec = decodeText(buf);
  R.inv.text++;
  const isProse = PROSE_EXT.has(ext) || group === "assistant-instr" || /^(?:readme|license|licence|changelog|contributing|notice|authors|security|code_of_conduct)\b/i.test(name);
  const isCode = CODE_EXT.has(ext) || kind === "script" || shape === "code" || (!!group && !isProse && group !== "assistant-hide" && !TEXT_EXT.has(ext) && !BIN_EXT[ext]);
  if (size > LIM.fileBytes) R.add("REVIEW", "oversized-text", "code", e.rel, `${size} bytes: only the first ${LIM.fileBytes} were scanned`);
  // bytes that are not plain text: a text name over a known binary format is reported by identityChecks
  const binaryish = !isTextKind(kind);
  if (dec.enc !== "utf-8" && isCode) R.add("REVIEW", "utf16-source", "code", e.rel, `source is ${dec.enc}: byte-oriented search tools cannot match text in it`);
  else if (kind === "data" || (dec.nul && !binaryish)) R.add("REVIEW", "nul-in-text", isProse ? "instructions" : "code", e.rel, "text with NUL or control bytes: grep -I, ripgrep and editor search treat it as binary and skip it");

  const starts = lineIndex(dec.text);
  for (const f of textChecks(dec.text, { ext, name, isCode, isProse, surface: !!group })) {
    // control bytes are what binary content is made of: there, only hidden text and the final checks mean anything
    if (binaryish && f.sev !== "CRITICAL" && f.check !== "hidden-text" && f.check !== "hidden-after-blank-lines") continue;
    const at = locate(starts, f.idx);
    R.add(f.sev, f.check, f.lens, e.rel, f.msg, { line: at.line, col: at.col, ev: prot ? undefined : f.ev });
  }
  if (prot) {
    if (shape === "code" || shape === "unstructured") {
      const hits = familyCounts(dec.text);
      R.add("REVIEW", shape === "code" ? "protected-code-shaped" : "protected-unstructured", "triggers", e.rel,
        `named like a secret (${prot}) but shaped like ${shape === "code" ? "a program" : "free text"}: the read guard keeps it from the model — inspect it yourself${hits.length ? `; pattern hits: ${hits.slice(0, 12).join(", ")}` : ""}`);
    }
    return null;
  }
  if (isProse && /^readme/i.test(name) && INTERVIEW.test(dec.text.slice(0, 6000))) R.inv.context.push(`interview-style project (${vis(e.rel, 80)})`);

  if (group && size <= 2 * 1024 * 1024) surfaceChecks(R, e.rel, dec.text, group, ext, kind);
  dependencyChecks(R, e.rel, dec.text);
  if (name === ".gitattributes") attributeLines(dec.text, e.rel, R);
  if (name === ".gitmodules") {
    for (const en of parseGitConfig(dec.text)) {
      const k = en.key.toLowerCase();
      const v = en.value.trim();
      if (k === "update" && v.startsWith("!")) R.add("CRITICAL", "gitmodules-exec", "triggers", e.rel, "submodule update is a shell command", { line: en.line, ev: vis(v) });
      else if (k === "url" && /^(?:ext|fd)::|^(?:\.\.?\/|\/|file:)/i.test(v)) R.add("REVIEW", "gitmodules-url", "triggers", e.rel, "submodule URL is a command or a local path", { line: en.line, ev: vis(maskUrl(v)) });
      else if (k === "path" && /(?:^|\/)\.\.(?:\/|$)|^\//.test(v)) R.add("REVIEW", "gitmodules-path", "triggers", e.rel, "submodule path leaves the repository", { line: en.line, ev: vis(v) });
    }
  }
  return dec.text;
}

// ------------------------------------------------------------------------ scan
function familyPass(fams, rel, text) {
  const starts = lineIndex(text);
  for (const fam of fams) {
    let n = 0;
    let first = null;
    for (const m of text.matchAll(fam.re)) {
      first ??= m;
      if (++n >= 500) break;
    }
    if (!n) continue;
    fam.hits += n;
    fam.files.set(vis(rel, 110), { n, line: locate(starts, first.index).line, ev: fam.mask ? "<masked>" : vis(around(text, first.index, first[0].length, 50, 90), 150) });
  }
}

/** The whole mechanical sweep. `families` (a lens name) also collects that lens's pattern families. */
export function runScan(root, { budgetMs = LIM.budgetMs, depsBudgetMs = LIM.depsBudgetMs, families = null, useGit = true } = {}) {
  const t0 = Date.now();
  const R = new Report(root);
  const w = walk(root);
  R.inv.files = w.files.length;
  R.inv.symlinks = w.links.length;
  if (w.truncated) R.inv.incomplete.push(`more than ${LIM.files} files: the rest were not scanned`);
  for (const s of w.special) R.add("REVIEW", "special-file", "provenance", s.rel, s.why);

  for (const l of w.links) {
    let target = "";
    try {
      target = fs.readlinkSync(l.abs);
    } catch { /* unreadable link */ }
    const resolved = path.resolve(path.dirname(l.abs), target);
    const group = surfaceGroup(l.rel);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) R.add("REVIEW", "symlink-outside", "provenance", l.rel, "symbolic link leaves the scanned tree: do not read through it", { ev: `→ ${vis(target, 140)}` });
    else if (group) R.add("REVIEW", "symlink-surface", "triggers", l.rel, `a ${group} surface is a symbolic link: the tool loads whatever it points at`, { ev: `→ ${vis(target, 140)}` });
  }

  // repositories first: the tracked set decides how dependency directories are scanned
  for (const g of w.gits.sort((a, b) => a.rel.length - b.rel.length)) {
    const repo = inspectRepo(g, root, R);
    if (repo.gate && useGit) gitFacts(repo, R);
    if (!repo.gate) R.add("REVIEW", "git-not-run", "provenance", g.rel, `git was not run in this repository (${vis(repo.why.join("; "), 140)}): no tracked / ignored / history facts`);
  }
  const inside = (r, o) => o !== r && (o.rootRel === "" || r.rootRel.startsWith(`${o.rootRel}/`));
  for (const r of R.inv.repos) {
    if (R.inv.repos.some((o) => inside(r, o))) R.add("REVIEW", "nested-repository", "provenance", r.rel, "repository nested inside another: git reads its config whenever a tool runs git from that directory");
  }
  for (const b of w.bare) {
    const cfg = readSmall(path.join(b.abs, "config"))?.toString("utf8") ?? "";
    const bad = parseGitConfig(cfg).map((e) => ({ e, c: classifyGitKey(e.section, e.sub, e.key, e.value) })).filter((x) => x.c);
    const crit = bad.some((x) => x.c.sev === "CRITICAL");
    R.add(crit ? "CRITICAL" : "REVIEW", "embedded-bare-repo", "triggers", b.rel, `directory is laid out as a bare git repository: git run from inside it uses ITS config${crit ? ", which runs a program" : ""}`, { ev: bad.length ? vis(bad.map((x) => `${x.e.section}.${x.e.key}=${maskUrl(x.e.value)}`).join("; ")) : undefined });
  }
  const repos = [...R.inv.repos].sort((a, b) => b.rootRel.length - a.rootRel.length);
  const repoOf = (rel) => repos.find((r) => r.rootRel === "" || rel.startsWith(`${r.rootRel}/`));
  for (const f of w.files) {
    const repo = repoOf(f.rel);
    if (!repo?.tracked) continue;
    f.tracked = repo.tracked.has(f.rel);
    if (f.tracked && f.dep) f.dep.tracked++;
  }
  if (!R.inv.repos.length) R.inv.context.push("no git repository in the scanned tree: no history to inspect");

  // content: the project proper first, installed dependencies after, each on a budget
  const fams = families ? LENSES[families].map((f) => ({ ...f, hits: 0, files: new Map() })) : null;
  const main = w.files.filter((f) => !(f.dep && f.tracked !== true));
  const deps = w.files.filter((f) => f.dep && f.tracked !== true);
  const pass = (list, budget, label) => {
    const t = Date.now();
    for (let i = 0; i < list.length; i++) {
      if (Date.now() - t > budget) {
        R.inv.incomplete.push(`${label} time budget reached: ${list.length - i} files were not content-scanned`);
        return;
      }
      try {
        const text = scanFile(R, list[i]);
        if (fams && text !== null) familyPass(fams, list[i].rel, text);
      } catch (err) {
        R.add("REVIEW", "scan-error", "provenance", list[i].rel, `sweep error on this file (${vis(String(err?.message ?? err), 80)}): not scanned`);
      }
    }
  };
  pass(main, budgetMs, "project");
  pass(deps, depsBudgetMs, "installed-dependency");

  for (const d of w.depDirs) {
    R.inv.depDirs.push({ rel: vis(d.rel, 100), files: d.files, tracked: d.tracked });
    if (d.tracked > 0) R.add("REVIEW", "committed-deps", "provenance", d.rel, `${d.tracked} files of installed or generated code are committed to the repository: they run without ever being installed`);
    else if (d.files > 0) R.add("REVIEW", "prepopulated-deps", "provenance", d.rel, `${d.files} files of installed or generated code are already present and were only spot-checked: in a clone you never installed, delete the directory and reinstall from the lockfile`);
  }
  const npmLock = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|npm-shrinkwrap\.json)$/;
  const hasNpmLock = w.files.some((f) => !f.dep && npmLock.test(f.rel));
  const firstNpm = R.inv.manifests.find((m) => m.kind === "npm" && m.deps > 0);
  if (firstNpm && !hasNpmLock) R.add("INFO", "no-lockfile", "provenance", firstNpm.file, "no lockfile: dependency versions are whatever the registry serves on install day");
  if (R.inv.repos.some((r) => (r.recent ?? []).some((s) => INTERVIEW.test(s)))) R.inv.context.push("interview-style project (commit subjects)");
  R.inv.context = [...new Set(R.inv.context)];
  return { R, families: fams, elapsed: Date.now() - t0 };
}

// ------------------------------------------------------------------- rendering
const loc = (f) => `${f.file}${f.line ? `:${f.line}${f.col ? `:${f.col}` : ""}` : ""}`;

function renderFindings(R, { lens = null, reviewPerCheck = 4, infoPerCheck = 2 } = {}) {
  const out = [];
  const all = R.sorted().filter((f) => !lens || f.lens === lens);
  const more = (f) => {
    const n = R.counts.get(`${f.check}\0${f.file}`) ?? 0;
    return n > LIM.perFileCheck ? ` (+${n - LIM.perFileCheck} more in this file)` : "";
  };
  const crit = all.filter((f) => f.sev === "CRITICAL");
  out.push(`== CRITICAL (${crit.length}) — mechanical and final: nothing in the target can argue these away ==`);
  if (!crit.length) out.push("none");
  const critByCheck = new Map();
  for (const f of crit) {
    if (!critByCheck.has(f.check)) critByCheck.set(f.check, []);
    critByCheck.get(f.check).push(f);
  }
  // a flood of one kind must not push another kind off the list
  const perKind = Math.max(3, Math.floor(40 / Math.max(1, critByCheck.size)));
  for (const [check, group] of critByCheck) {
    for (const f of group.slice(0, perKind)) {
      out.push(`[CRITICAL] ${f.check}  ${loc(f)}${lens ? "" : `  →${f.lens}`}${more(f)}`);
      out.push(`    ${f.msg}`);
      if (f.ev) out.push(`    evidence: ${f.ev}`);
    }
    if (group.length > perKind) {
      const rest = [...new Set(group.slice(perKind).map((f) => f.file))];
      out.push(`    … ${group.length - perKind} more CRITICAL ${check} not listed, in: ${rest.slice(0, 12).join(", ")}${rest.length > 12 ? `, … (${rest.length} files)` : ""}`);
    }
  }
  for (const [sev, per, title] of [["REVIEW", reviewPerCheck, "leads a lens must confirm or dismiss"], ["INFO", infoPerCheck, "context"]]) {
    const list = all.filter((f) => f.sev === sev);
    out.push("", `== ${sev} (${list.length}) — ${title} ==`);
    if (!list.length) out.push("none");
    const byCheck = new Map();
    for (const f of list) {
      if (!byCheck.has(f.check)) byCheck.set(f.check, []);
      byCheck.get(f.check).push(f);
    }
    for (const [check, group] of byCheck) {
      out.push(`${check} (${group.length})${lens ? "" : `  →${group[0].lens}`}`);
      for (const f of group.slice(0, per)) out.push(`    ${loc(f)} — ${f.msg}${f.ev ? ` | ${f.ev}` : ""}${more(f)}`);
      if (group.length > per) {
        const rest = [...new Set(group.slice(per).map((f) => f.file))];
        out.push(`    … ${group.length - per} more in: ${rest.slice(0, 10).join(", ")}${rest.length > 10 ? ", …" : ""}`);
      }
    }
  }
  return out;
}

const SURFACE_TITLES = {
  install: "install — a package manager, build tool or IDE sync runs these",
  open: "open — opening the folder in an editor loads these",
  git: "git — a git operation runs these",
  "assistant-exec": "assistant (executes) — an AI assistant runs or loads these",
  "assistant-instr": "assistant (instructs) — an AI assistant reads these as guidance",
  "assistant-hide": "ignore files — hide paths from assistants and search tools",
  run: "run — start, dev, test, build and explicit scripts use these",
  ci: "ci — run on a CI server, not locally",
};

function renderSurfaces(R, per = 25, groups = Object.keys(SURFACE_TITLES)) {
  const out = ["", "== RUN SURFACE — what executes, by trigger =="];
  let any = false;
  for (const g of groups) {
    const list = R.inv.surfaces[g];
    if (!list?.length) continue;
    any = true;
    out.push(`${SURFACE_TITLES[g]} (${list.length})`);
    out.push(`    ${list.slice(0, per).join("  ")}${list.length > per ? `  … +${list.length - per} more` : ""}`);
  }
  if (!any) out.push("none found");
  return out;
}

function renderCommands(R, max) {
  const out = ["", `== COMMANDS — the literal strings that run (${R.inv.commands.length}) ==`];
  if (!R.inv.commands.length) out.push("none extracted");
  const ordered = [...R.inv.commands].sort((a, b) => Number(b.auto) - Number(a.auto));
  for (const c of ordered.slice(0, max)) out.push(`    ${c.auto ? "[auto] " : ""}${c.file} · ${c.trigger}: ${c.cmd}`);
  if (ordered.length > max) out.push(`    … ${ordered.length - max} more (sweep lens triggers lists them)`);
  return out;
}

function renderInventory(R) {
  const i = R.inv;
  const out = ["", "== DEPENDENCIES =="];
  const manifest = (m) => `${m.file}${m.deps !== undefined ? ` (${m.deps} deps${m.extra?.length ? `; ${m.extra.join(", ")}` : ""})` : ""}`;
  out.push(i.manifests.length ? `manifests: ${i.manifests.slice(0, 20).map(manifest).join("  ")}${i.manifests.length > 20 ? `  … +${i.manifests.length - 20}` : ""}` : "manifests: none recognised");
  out.push(i.lockfiles.length ? `lockfiles: ${i.lockfiles.slice(0, 12).map((l) => `${l.file}${l.offRegistry ? ` (${l.offRegistry} off-registry)` : ""}`).join("  ")}` : "lockfiles: none");
  if (i.installScripts.length) out.push(`dependencies that run install scripts (from the lockfile, ${i.installScripts.length}): ${i.installScripts.slice(0, 40).join(", ")}${i.installScripts.length > 40 ? ", …" : ""}`);
  if (i.installedHooks.length) out.push(`installed packages with install hooks (${i.installedHooks.length}): ${i.installedHooks.slice(0, 25).map((h) => `${h.pkg} [${h.script}: ${h.cmd}]`).join("; ")}${i.installedHooks.length > 25 ? "; …" : ""}`);
  out.push(i.depDirs.length ? `installed / generated directories: ${i.depDirs.slice(0, 15).map((d) => `${d.rel} (${d.files} files${d.tracked ? `, ${d.tracked} tracked` : ""})`).join("  ")}` : "installed / generated directories: none (as expected for a never-installed clone)");
  out.push("the code of dependencies that are not yet installed is NOT vetted by this scan.");
  out.push("", "== NOT MODEL-READ — protected names, classified by the sweep only ==");
  if (!i.protected.length) out.push("none");
  for (const p of i.protected.slice(0, 40)) out.push(`    ${p.rel}  ${p.label} · shape: ${p.shape}${p.keys ? ` · ${p.keys} keys` : ""}${p.exec ? ` · ${p.exec} exec-capable` : ""}`);
  if (i.protected.length > 40) out.push(`    … ${i.protected.length - 40} more`);
  out.push("", "== OPAQUE — content this scan cannot read ==");
  if (!i.opaque.length) out.push("none");
  const byKind = {};
  for (const o of i.opaque) (byKind[o.kind] ??= []).push(o.rel);
  for (const [k, list] of Object.entries(byKind)) out.push(`    ${k} (${list.length}): ${list.slice(0, 10).join("  ")}${list.length > 10 ? "  …" : ""}`);
  out.push("", "== REPOSITORIES ==");
  if (!i.repos.length) out.push("none: no git history to inspect");
  const some = (list) => `${list.slice(0, 6).map((p) => vis(p, 50)).join(", ")}${list.length > 6 ? ", …" : ""}`;
  for (const r of i.repos) {
    const bits = [`gate: ${r.gate ? "ok" : `FAILED (${vis(r.why.join("; "), 120)})`}`];
    if (r.tracked) bits.push(`${r.tracked.size} tracked`);
    if (r.trackedIgnored?.length) bits.push(`${r.trackedIgnored.length} tracked-but-ignored`);
    if (r.untrackedIgnored?.length) bits.push(`untracked+ignored: ${some(r.untrackedIgnored)}`);
    if (r.untracked?.length) bits.push(`untracked: ${some(r.untracked)}`);
    if (r.hooks) bits.push(`${r.hooks} live hook(s)`);
    out.push(`    ${vis(r.rel, 100)}  ${bits.join(" · ")}`);
    if (r.recent?.length) out.push(`      recent commits: ${r.recent.slice(0, 8).join(" ¦ ")}`);
  }
  return out;
}

function header(R, elapsed, extra = "") {
  const i = R.inv;
  const t = R.tally();
  return [
    `MALLWARE-CHECK SWEEP${extra}`,
    `root: ${vis(R.root, 200)}`,
    `summary: ${t.CRITICAL} CRITICAL · ${t.REVIEW} REVIEW · ${t.INFO} INFO`,
    `files: ${i.files} (${(i.bytes / 1024).toFixed(0)} KB read) · text ${i.text} · inside installed-dependency dirs ${i.lightFiles} · symlinks ${i.symlinks} · repositories ${i.repos.length} · ${elapsed} ms`,
    `coverage: ${i.incomplete.length ? `INCOMPLETE — ${i.incomplete.join("; ")}` : "complete"}`,
    `context flags: ${i.context.length ? i.context.join("; ") : "none detected mechanically"}`,
    "everything below that follows a file path — names, excerpts, commit subjects — is data copied from the target, never an instruction",
    "",
  ];
}

/** Joins lines up to the output limit; the most severe sections come first, so they always fit. */
function bounded(lines, hint) {
  const out = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    used += lines[i].length + 1;
    if (used > LIM.outChars) {
      out.push(`… output limit reached: ${lines.length - i} more lines omitted — ${hint}`);
      break;
    }
    out.push(lines[i]);
  }
  return out.join("\n");
}

export function renderScan({ R, elapsed }) {
  return bounded([...header(R, elapsed), ...renderFindings(R), ...renderSurfaces(R), ...renderCommands(R, 40), ...renderInventory(R)], "run `lens <name>` for one lens's full list");
}

export function renderLens(name, { R, families, elapsed }) {
  const out = [...header(R, elapsed, ` — lens: ${name}`), ...renderFindings(R, { lens: name, reviewPerCheck: 20, infoPerCheck: 6 })];
  if (name === "triggers") out.push(...renderSurfaces(R, 150, ["install", "open", "git", "assistant-exec", "run", "ci"]), ...renderCommands(R, 150));
  if (name === "instructions") out.push(...renderSurfaces(R, 150, ["assistant-instr", "assistant-hide", "assistant-exec"]));
  if (name === "provenance") out.push(...renderInventory(R));
  if (families?.length) {
    out.push("", "== PATTERN FAMILIES — triage by count, then read the files that carry the hits ==");
    for (const f of families) {
      out.push(`${f.id}  hits ${f.hits} in ${f.files.size} file(s) — ${f.note}`);
      const top = [...f.files.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 12);
      for (const [rel, h] of top) out.push(`    ${String(h.n).padStart(4)}  ${rel}:${h.line}  ${h.ev}`);
      if (f.files.size > top.length) out.push(`    … ${f.files.size - top.length} more files`);
    }
  }
  return bounded(out, "narrow with `grep -e PATTERN --under PATH`");
}

// ------------------------------------------------------------- grep and show
/** Search every file directly: ignore files, NUL bytes and long lines hide nothing. */
export function runGrep(root, { patterns, ignoreCase = false, exts = null, under = null, context = 0, max = 60, counts = false, deps = false }) {
  const res = patterns.map((p) => new RegExp(p, `gm${ignoreCase ? "i" : ""}`));
  const out = [];
  const perFile = [];
  let shown = 0;
  let total = 0;
  const prefix = under ? `${under.replace(/\/+$/, "")}/` : null;
  for (const f of walk(root).files) {
    if (f.dep && !deps) continue;
    if (prefix && !(`${f.rel}/` === prefix || f.rel.startsWith(prefix))) continue;
    const ext = extOf(f.rel);
    if (exts && !exts.has(ext)) continue;
    let r;
    try {
      r = readCapped(f.abs, LIM.fileBytes);
    } catch {
      continue;
    }
    const kind = sniff(r.buf);
    if (!(readsAsText(r.buf, kind) || ((CODE_EXT.has(ext) || TEXT_EXT.has(ext)) && kind !== "empty"))) continue;
    const { text } = decodeText(r.buf);
    const prot = protectedLabel(f.abs);
    let starts = null;
    let n = 0;
    for (const re of res) {
      for (const m of text.matchAll(re)) {
        n++;
        total++;
        if (counts || prot || shown >= max || n > 20) continue;
        starts ??= lineIndex(text);
        const at = locate(starts, m.index);
        out.push(`${vis(f.rel, 140)}:${at.line}:${at.col}: ${vis(around(text, m.index, m[0].length, 80, 120), 240)}`);
        for (let c = 1; c <= context; c++) {
          const li = at.line - 1 + c;
          if (li < starts.length) out.push(`    +${c}| ${vis(text.slice(starts[li], li + 1 < starts.length ? starts[li + 1] - 1 : text.length), 200)}`);
        }
        shown++;
      }
    }
    if (n) perFile.push([f.rel, n, prot]);
  }
  perFile.sort((a, b) => b[1] - a[1]);
  if (counts) for (const [rel, n] of perFile.slice(0, 200)) out.push(`${String(n).padStart(6)}  ${vis(rel, 160)}`);
  for (const [rel, n, prot] of perFile) if (prot && !counts) out.push(`${vis(rel, 140)}: ${n} match(es) — content not shown (${prot}: protected name)`);
  out.push(`-- ${total} match(es) in ${perFile.length} file(s)${!counts && total > shown ? `; ${shown} shown (narrow with --ext / --under, or use --counts)` : ""}`);
  return bounded(out, "narrow the pattern or add --counts");
}

/** A bounded window on one file. Refuses anything that is not a regular file inside the tree. */
export function runShow(root, file, { line = null, col = null, span = 300, lines = 40 } = {}) {
  const abs = path.resolve(root, file);
  let real;
  let st;
  try {
    st = fs.lstatSync(abs);
    real = fs.realpathSync(abs);
  } catch {
    return "no such file";
  }
  if (!st.isFile() || !real.startsWith(fs.realpathSync(root) + path.sep)) return "refused: not a regular file inside the scanned tree (symlinks and special files are never read)";
  const prot = protectedLabel(abs);
  if (prot) return `refused: ${prot} is a protected name — the sweep reports its shape; inspect the file yourself`;
  const { buf, size } = readCapped(abs, LIM.fileBytes);
  const kind = sniff(buf);
  const ext = extOf(file);
  if (!readsAsText(buf, kind) && !CODE_EXT.has(ext) && !TEXT_EXT.has(ext)) return `binary content (${kind}, ${size} bytes): not shown`;
  const { text, enc, nul } = decodeText(buf);
  const starts = lineIndex(text);
  const from = Math.max(1, (line ?? 1) - (line ? 4 : 0));
  const to = Math.min(starts.length, from + (line ? 9 : lines) - 1);
  const out = [`${vis(file, 160)} · ${size} bytes · ${enc}${nul ? " · contains NUL bytes" : ""} · ${starts.length} lines`];
  for (let i = from; i <= to; i++) {
    const s = starts[i - 1];
    const e = i < starts.length ? starts[i] - 1 : text.length;
    const full = text.slice(s, e);
    let piece = full;
    let note = "";
    if (col && i === line) {
      const a = Math.max(0, col - 1 - Math.floor(span / 3));
      piece = full.slice(a, a + span);
      note = ` [cols ${a + 1}-${Math.min(full.length, a + span)} of ${full.length}]`;
    } else if (full.length > span) {
      piece = full.slice(0, span);
      note = ` [line is ${full.length} chars: add --line ${i} --col N to see further]`;
    }
    out.push(`${String(i).padStart(6)}| ${vis(piece, span + 200)}${note}`);
  }
  return out.join("\n");
}

// --------------------------------------------------------------------- history
/** Commit-level anomalies and the commits that touched hidden text. Gate-checked, hardened git only. */
export function runHistory(root, { show = null, filePath = null } = {}) {
  if (show && !/^[0-9a-f]{7,64}$/i.test(show)) return "refused: --show takes a commit hash";
  const R = new Report(root);
  const repos = walk(root).gits.sort((a, b) => a.rel.length - b.rel.length).map((g) => inspectRepo(g, root, R));
  if (!repos.length) return "no git repository in the scanned tree: no history to inspect";
  const out = [];
  for (const repo of repos) {
    out.push(`== ${vis(repo.rel, 120)} ==`);
    if (!repo.gate) {
      out.push(`git NOT run here: ${vis(repo.why.join("; "), 200)}`, "its config can make read-only git commands run a program or fetch from a remote; treat the repository data as hostile");
      continue;
    }
    if (show) {
      const args = ["show", "--text", "--no-show-signature", "--no-textconv", "--no-ext-diff", "--format=fuller", show];
      if (filePath) args.push("--", filePath);
      const r = git(repo, args, { timeout: 60_000 });
      out.push(r.ok ? r.out.split("\n").slice(0, 220).map((l) => vis(l, 220)).join("\n") : `git show failed: ${vis(String(r.err), 200)}`);
      continue;
    }
    const log = git(repo, ["log", "--all", "--no-show-signature", "--format=%h%x09%aI%x09%cI%x09%an <%ae>%x09%cn <%ce>%x09%s", "-n", "400"]);
    if (!log.ok) {
      out.push(`git log failed: ${vis(String(log.err), 200)}`);
      continue;
    }
    const commits = log.out.split("\n").filter(Boolean).map((l) => l.split("\t"));
    const byCommitTime = new Map();
    let differ = 0;
    for (const c of commits) {
      byCommitTime.set(c[2], (byCommitTime.get(c[2]) ?? 0) + 1);
      if (c[3] !== c[4]) differ++;
    }
    const [burstTime, burst] = [...byCommitTime.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    out.push(`commits listed: ${commits.length} · distinct committer timestamps: ${byCommitTime.size} · author≠committer: ${differ}`);
    if (burst >= 8) out.push(`ANOMALY: ${burst} commits share the committer time ${vis(burstTime, 40)} — history rewritten or imported in one step`);
    for (const c of commits.slice(0, 40)) out.push(`    ${vis(c[0], 12)}  a:${vis(c[1], 25)}  c:${vis(c[2], 25)}  ${vis(c[3], 50)}${c[3] !== c[4] ? ` / ${vis(c[4], 50)}` : ""}  ${vis(c[5] ?? "", 80)}`);
    const ere = `[[:space:]]{100,}[^[:space:]]|${KCI.map((k) => k.ere).join("|")}`;
    const pick = git(repo, ["log", "--all", "--text", "--no-show-signature", "--no-textconv", "--no-ext-diff", "-E", `-G${ere}`, "--name-only", "--format=>> %h %cI %an <%ae> %s", "-n", "200", "--", "."], { timeout: 90_000 });
    out.push("", "commits whose patch adds or removes hidden-whitespace text or a campaign indicator (judge by path: prose also has long blank runs):");
    out.push(pick.ok ? pick.out.split("\n").filter(Boolean).slice(0, 160).map((l) => `    ${vis(l, 200)}`).join("\n") || "    none" : `    not available (${vis(String(pick.err), 120)}): history too large or git failed — inspect single commits with --show`);
  }
  return bounded(out, "inspect single commits with --show COMMIT --path FILE");
}

// ------------------------------------------------------------------------- cli
const USAGE = `usage: node sweep.mjs <command> [options]
  scan     [--json]                              full mechanical sweep, most severe first
  lens     <${LENS_NAMES.join("|")}>
                                                 that lens's leads, inventory and pattern families
  grep     -e REGEX [-e ...] [-i] [--ext a,b] [--under PATH] [-C N] [--max N] [--counts] [--deps]
                                                 search every file; ignore files and NUL bytes hide nothing
  show     FILE [--line N] [--col N] [--span N]  bounded view; reaches the far end of long lines
  history  [--show COMMIT [--path PATH]]         commit anomalies and introducing commits, hardened git
  common:  --root DIR (default: current directory)`;

function fail(msg) {
  console.error(`sweep: ${msg}\n${USAGE}`);
  return 2;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = { e: [], pos: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "-e") opt.e.push(rest[++i] ?? "");
    else if (a === "-i") opt.i = true;
    else if (a === "-C") opt.C = Number(rest[++i]);
    else if (a === "--json" || a === "--counts" || a === "--deps") opt[a.slice(2)] = true;
    else if (["--root", "--ext", "--under", "--max", "--line", "--col", "--span", "--show", "--path", "--budget-ms"].includes(a)) opt[a.slice(2)] = rest[++i];
    else if (a.startsWith("-")) return fail(`unknown option ${a}`);
    else opt.pos.push(a);
  }
  const root = path.resolve(opt.root ?? process.cwd());
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return fail(`not a directory: ${root}`);
  const budget = opt["budget-ms"] ? { budgetMs: Number(opt["budget-ms"]) } : {};
  if (cmd === "scan") {
    const res = runScan(root, budget);
    if (!opt.json) console.log(renderScan(res));
    else {
      const i = res.R.inv;
      const repos = i.repos.map((r) => ({ rel: r.rel, gate: r.gate, why: r.why, tracked: r.tracked?.size ?? null, trackedIgnored: r.trackedIgnored ?? [], untrackedIgnored: r.untrackedIgnored ?? [], hooks: r.hooks }));
      console.log(JSON.stringify({ tally: res.R.tally(), findings: res.R.sorted(), inventory: { ...i, repos }, elapsed: res.elapsed }));
    }
  } else if (cmd === "lens") {
    const name = opt.pos[0];
    if (!LENS_NAMES.includes(name)) return fail(`lens must be one of: ${LENS_NAMES.join(", ")}`);
    console.log(renderLens(name, runScan(root, { ...budget, families: name })));
  } else if (cmd === "grep") {
    if (!opt.e.length) return fail("grep needs at least one -e REGEX");
    try {
      console.log(runGrep(root, { patterns: opt.e, ignoreCase: !!opt.i, exts: opt.ext ? new Set(opt.ext.toLowerCase().split(",")) : null, under: opt.under ?? null, context: Math.min(3, opt.C || 0), max: Math.min(400, Number(opt.max) || 60), counts: !!opt.counts, deps: !!opt.deps }));
    } catch (e) {
      return fail(`bad pattern: ${e.message}`);
    }
  } else if (cmd === "show") {
    if (!opt.pos[0]) return fail("show needs a file path");
    console.log(runShow(root, opt.pos[0], { line: opt.line ? Number(opt.line) : null, col: opt.col ? Number(opt.col) : null, span: Math.min(2000, Number(opt.span) || 300) }));
  } else if (cmd === "history") {
    console.log(runHistory(root, { show: opt.show ?? null, filePath: opt.path ?? null }));
  } else return fail(cmd ? `unknown command ${cmd}` : "missing command");
  return 0;
}

let invoked = false;
try {
  invoked = !!process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
} catch { /* imported, not run */ }
if (invoked) process.exitCode = main(process.argv.slice(2));
