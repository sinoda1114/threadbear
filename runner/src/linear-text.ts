// Small text scans that take time in proportion to their input, for text a
// repo or a model writes. The regexes these replace (`/\s+#.*$/`,
// `/[.,]+$/`, a lazy capture before `\s*$`) start again at every position
// of a long run of spaces or punctuation and scan to its end each time, so
// a few hundred KB of spaces held the runner's one event loop for minutes
// (Gautam's security scan, 6 Nov 2026: F9, F24 to F27, F29, F30). Each one
// here gives what the regex it replaced gave; test/unit/redos.test.ts
// holds them to that.

import { cutSafely, safeEnd, safeTransform } from './safe-cut.ts';

// What `\s` matches, for one UTF-16 unit. String.prototype.trim strips the
// same set.
export function isSpace(c: string | undefined): boolean {
  if (c === undefined) return false;
  const n = c.charCodeAt(0);
  if (n === 0x20 || (n >= 0x09 && n <= 0x0d)) return true;
  if (n < 0xa0) return false;
  return n === 0xa0 || n === 0x1680 || (n >= 0x2000 && n <= 0x200a) || n === 0x2028 || n === 0x2029 || n === 0x202f || n === 0x205f || n === 0x3000 || n === 0xfeff;
}

// What `.` doesn't match: a regex's `.*$` fails on text with one of these
// after it, which is what turned `/\s+#.*$/` from a miss into a long one.
export function isLineBreak(c: string | undefined): boolean {
  return c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
}

export function hasLineBreak(s: string): boolean {
  return /[\n\r\u2028\u2029]/.test(s);
}

export function lastLineBreakIn(s: string): number {
  for (let i = s.length - 1; i >= 0; i--) if (isLineBreak(s[i])) return i;
  return -1;
}

// `s.replace(/[<chars>]+$/, '')`: the run of these characters at the end
// goes.
export function trimEndOf(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1]!)) end--;
  return end === s.length ? s : s.slice(0, end);
}

// `s.replace(/^[<chars>]+/, '')`.
export function trimStartOf(s: string, chars: string): string {
  let start = 0;
  while (start < s.length && chars.includes(s[start]!)) start++;
  return start ? s.slice(start) : s;
}

// `s.replace(/[<chars>\s]+$/, '')`: these characters and whitespace.
export function trimEndOfOrSpace(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && (chars.includes(s[end - 1]!) || isSpace(s[end - 1]))) end--;
  return end === s.length ? s : s.slice(0, end);
}

// An unquoted .env value without its comment: `value.replace(/\s+#.*$/,
// '')`. The comment is the first `#` with whitespace before it, and the
// whitespace goes with it. As with the regex, a `#` with a line break
// anywhere after it (a lone \r) isn't one, since `.*$` can't reach the end
// across it.
export function stripEnvComment(value: string): string {
  const from = lastLineBreakIn(value) + 1;
  for (let i = Math.max(from, 1); i < value.length; i++) {
    if (value[i] !== '#' || !isSpace(value[i - 1])) continue;
    let start = i - 1;
    while (start > 0 && isSpace(value[start - 1])) start--;
    return value.slice(0, start);
  }
  return value;
}

// `/:\/\/[^/@\s]+:[^/@\s]+@/.test(s)`: an address with a user and a
// password in it ("postgres://me:pw@host"). After each "://", the run up to
// the next "/", "@" or whitespace has to end at an "@" and have a ":" with
// something either side of it. The runs never overlap, as each "://" has a
// "/" that ends the run before it.
export function hasUrlCredentials(s: string): boolean {
  for (let p = s.indexOf('://'); p >= 0; p = s.indexOf('://', p + 1)) {
    let end = p + 3;
    while (end < s.length && s[end] !== '/' && s[end] !== '@' && !isSpace(s[end])) end++;
    if (s[end] !== '@') continue;
    for (let c = p + 4; c < end - 1; c++) if (s[c] === ':') return true;
  }
  return false;
}

// `s.replace(/[?#].*$/, '')`: from the first `?` or `#` with no line break
// after it.
export function cutQueryAndHash(s: string): string {
  for (let i = lastLineBreakIn(s) + 1; i < s.length; i++) if (s[i] === '?' || s[i] === '#') return s.slice(0, i);
  return s;
}

// `/\{[\s\S]*\}/.exec(text)?.[0]`: from the first `{` to the last `}`.
export function outermostBraces(text: string): string | undefined {
  const open = text.indexOf('{');
  if (open < 0) return undefined;
  const close = text.lastIndexOf('}');
  return close > open ? text.slice(open, close + 1) : undefined;
}

// `[title](target)` links, left to right and not overlapping, as
// `/\[([^\]<title stops>]{min,max})\]\(([^)<target stops>]{min,})\)/g`
// finds them, each replaced by what `replace` returns. The regex starts at
// every `[` and scans ahead for the `]` and the `)`, so a run of "[" or of
// "[](" with neither cost the square of its length; here each search
// picks up where the last one for that `[` or `](` stopped.
export type LinkShape = {
  // Besides "]": a newline, or nothing.
  titleStopsAtNewline: boolean;
  titleMin: number;
  titleMax: number;
  // Besides ")": whitespace, or nothing.
  targetStopsAtSpace: boolean;
  targetMin: number;
  // The title holds balanced brackets of its own (`[prod]` inside a
  // label): read to the `]` at depth 0, not the first `]`.
  titleNestsBrackets?: boolean;
  // The target holds balanced parens of its own, as a Wikipedia link's
  // `(planet)` does: read to the `)` at depth 0, not the first `)`.
  targetNestsParens?: boolean;
  // A `[…](…)` inside a `` `…` `` run is code, not a link: skip it.
  skipCodeSpans?: boolean;
  // A `<…>` target runs to its `>` then `)`; parens inside it aren't the
  // pair table's business. Off for callers that don't write that form.
  targetAngleBrackets?: boolean;
  // A `[` behind an odd run of backslashes is escaped, not a mark. Off
  // for callers that match what their regex found, escapes or not.
  honorEscapes?: boolean;
  // Shared scan budget: every target-end parse spends from it, so a
  // line built of failing candidates can't make every pass re-read its
  // whole share. Empty means later candidates just don't parse.
  fuel?: { left: number };
  // Code positions already judged on `inside` (link marks exempt) — a
  // caller that worked them out hands them over so a title's backtick
  // can't hide a link or unmake the span after it. Only trusted when
  // `inside` is given, and only while it covers `inside`'s length.
  codeMask?: Uint8Array;
};

// Positions behind an odd run of backslashes — a mark there is escaped,
// so not a mark. One pass writes them all, so a run of backslashes
// costs its own length, not its square.
function escapedMask(text: string): Uint8Array {
  const m = new Uint8Array(text.length);
  let bs = 0;
  for (let i = 0; i < text.length; i++) {
    m[i] = bs & 1;
    bs = text[i] === '\\' ? bs + 1 : 0;
  }
  return m;
}

// The index of the link's own ')', for shapes that take <…> targets and
// quoted titles: a <…> run to its '>', or a bare run that ends where
// the link's '(' does — its parens stay balanced and its spaces stay
// out — then an optional "…", '…' or (…) title, then ')'. -1 when it
// doesn't parse; a paren inside a quoted title is the title's, never
// the link's. The bare run is a forward scan of its own (a pair table
// would count the title's parens against the link's), so the text is
// read once per candidate.
function linkTargetEnd(
  text: string,
  from: number,
  skip: ((i: number) => boolean) | undefined,
  seek: { gt: (f: number) => number; dq: (f: number) => number; sq: (f: number) => number; pc: (f: number) => number },
  fuel?: { left: number },
): number {
  let i: number;
  // A seeker's answer that's skipped — escaped, or code — isn't a stop:
  // ask again past it, which the seeker's own forward cursor keeps cheap.
  const live = (find: (f: number) => number, at: number): number => {
    let p = find(at);
    while (p >= 0 && skip?.(p)) p = find(p + 1);
    if (fuel !== undefined) fuel.left -= Math.max(1, p < 0 ? 8 : p - at);
    return p;
  };
  let f = from;
  // "( https://…" — a link's own blanks before its target, a line
  // break among them.
  while (isSpace(text[f])) f++;
  if (text[f] === '<') {
    const gt = live(seek.gt, f + 1);
    if (gt < 0 || hasLineBreak(text.slice(f, gt))) return -1;
    i = gt + 1;
  } else {
    // A bare target ends at its link's ')' (parens balanced), or at a
    // stop that starts a title or ends the try. Skipped positions —
    // escapes, code — count for neither. The apps' own schemes write
    // blanks inside the parens (`work:npm test`), so their run ends
    // only at ')' or the try's end.
    const roomy = /^(?:work|thread|review):/i.test(text.slice(f, f + 8));
    i = f;
    for (let depth = 0; ; i++) {
      const c = text[i];
      // A quote inside the run is just a character — a title only starts
      // after a blank — and a candidate this long is no link anyway.
      if (c === undefined || (fuel !== undefined && (fuel.left -= 1) <= 0)) return -1;
      if (skip?.(i)) continue;
      if (c === '(') depth++;
      else if (c === ')') { if (depth === 0) break; depth--; }
      // An escaped mark is skipped, so a backslash here is the target's
      // own character (`docs/Guide\[v2\].md`), never a stop.
      else if (depth === 0 && !roomy && isSpace(c)) break;
    }
  }
  // An optional title: whitespace, a line break among it, then a
  // quoted or (…) run, then ')' — with room for blanks between the
  // title's close and the ')'.
  if (isSpace(text[i])) {
    let j = i;
    while (isSpace(text[j])) j++;
    // "(target )" — a title-less link can leave blanks before its ")".
    if (text[j] === ')') return j;
    // A blank line between the target and what follows isn't a title's
    // gap — the link ended at the blank.
    if (/\r?\n[ \t]*\r?\n|[\u2028\u2029]/.test(text.slice(i, j))) return -1;
    const q = text[j];
    const close = q === '"' ? live(seek.dq, j + 1) : q === "'" ? live(seek.sq, j + 1) : q === '(' ? live(seek.pc, j + 1) : -1;
    // A title can reach across a line break — a blank line can't.
    if (close > 0 && close - j < 4096 && !/\r?\n[ \t]*\r?\n|[\u2028\u2029]/.test(text.slice(j, close)) && !(q === '(' && hasOpen(text, j + 1, close, skip))) {
      let k = close + 1;
      while (isSpace(text[k])) k++;
      if (text[k] === ')') return k;
    }
  }
  // The link's own ')' — right after a bare run's balanced end, or
  // right after a <…> run's '>' (parens inside <…> are the target's).
  return text[i] === ')' ? i : -1;
}

// True where a bare "(" shows in the run — an escaped or in-code one
// is the run's own character, not a nested open.
const hasOpen = (text: string, from: number, to: number, skip?: (i: number) => boolean): boolean => {
  for (let p = from; p < to; p++) {
    if (text[p] === '\\') { p++; continue; }
    if (skip?.(p)) continue;
    if (text[p] === '(') return true;
  }
  return false;
};

// For each '(' its ')' and each ')' its '(' — one stack pass, so a
// question after it is a lookup. -1 where unmatched. A `skip` position
// (code, say) counts for neither side.
function pairMatch(text: string, open: string, close: string, skip?: (i: number) => boolean): Int32Array {
  const match = new Int32Array(text.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (skip?.(i)) continue;
    if (text[i] === open) stack.push(i);
    else if (text[i] === close && stack.length) {
      const o = stack.pop()!;
      match[o] = i;
      match[i] = o;
    }
  }
  return match;
}

// Positions inside `` ` `` runs, sorted and not overlapping: a run
// opens a span only a run of the same length closes; one left open is
// ordinary text, not code. An escaped backtick can't OPEN a span — but
// a backslash inside one is a plain character, so an escaped run still
// closes one. The runs are listed once, so an unmatched run never asks
// the rest of the text to be read again.
export function codeSpans(text: string, skip?: (i: number) => boolean): Array<[number, number]> {
  const esc = escapedMask(text);
  // A span lives inside one paragraph — a run can't close across a
  // blank line (a link between two such runs is a link, not code).
  const blanks: number[] = [];
  for (const m of text.matchAll(/\r?\n[ \t]*\r?\n|[\u2028\u2029]/g)) blanks.push(m.index);
  // Fenced blocks: a line of three or more backticks or tildes opens
  // one (a backtick fence's info line holds no other backtick), a bare
  // same-char line at least as long closes it, and one left open runs
  // to the end. A fenced example of a link is still an example — the
  // runs inside count for neither side of the inline pairing.
  const fenced = new Uint8Array(text.length);
  const fences: Array<[number, number]> = [];
  if (text.includes('\n')) {
    let fStart = -1, fLen = 0, fCh = '';
    for (const m of text.matchAll(/^[ \t]*(`{3,}|~{3,})[^\n]*/gm)) {
      const run = m[1]!;
      const at = m.index + m[0].indexOf(run);
      if (fStart < 0) {
        if (skip?.(at)) continue;
        if (run[0] === '`' && m[0].includes('`', at - m.index + run.length)) continue;
        fStart = m.index; fLen = run.length; fCh = run[0]!;
      } else if (run[0] === fCh && run.length >= fLen && m[0].trim() === run) {
        fences.push([fStart, m.index + m[0].length]);
        fenced.fill(1, fStart, m.index + m[0].length);
        fStart = -1;
      }
    }
    if (fStart >= 0) {
      fences.push([fStart, text.length]);
      fenced.fill(1, fStart);
    }
  }
  // An inline span crosses neither a paragraph's blank line nor a
  // fenced block — a fence between two runs keeps them two paragraphs'
  // marks, not one span's marks.
  const barriers = [...blanks, ...fences.map(([a]) => a)].sort((x, y) => x - y);
  const crossesBlank = (a: number, b: number): boolean => {
    let lo = 0, hi = barriers.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (barriers[mid]! <= a) lo = mid + 1; else hi = mid; }
    return lo < barriers.length && barriers[lo]! < b;
  };
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    if (text[i] !== '`' || fenced[i]) { i++; continue; }
    let j = i;
    while (j < text.length && text[j] === '`') j++;
    // A run whose start is skipped counts for neither side — inside a
    // link's marks it's a letter, never a mark.
    if (!skip?.(i)) {
      starts.push(i);
      ends.push(j);
    }
    i = j;
  }
  const byLen = new Map<number, number[]>();
  for (let k = 0; k < starts.length; k++) {
    const len = ends[k]! - starts[k]!;
    const list = byLen.get(len) ?? [];
    if (!list.length) byLen.set(len, list);
    list.push(k);
  }
  const spans: Array<[number, number]> = [];
  for (let k = 0; k < starts.length; k++) {
    // An escaped first char isn't the opener's — the run's tail can
    // still open, one shorter (`\` + `` opens a one-run span). Only
    // the first char can be escaped; inside a run every other char is
    // a backtick. The run still closes at its full length — inside a
    // span a backslash is a letter.
    const openAt = starts[k]! + (esc[starts[k]!] ? 1 : 0);
    const openLen = ends[k]! - openAt;
    if (openLen === 0) continue;
    const list = byLen.get(openLen);
    if (!list) continue;
    // The next run of the same length is this one's closer — a binary
    // search finds it in the list these runs already sit in.
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! <= k) lo = mid + 1; else hi = mid;
    }
    if (lo < list.length && !crossesBlank(openAt, ends[list[lo]!]!)) {
      spans.push([openAt, ends[list[lo]!]!]);
      k = list[lo]!; // everything to the closer is inside the span
    }
  }
  spans.push(...fences);
  spans.sort(([a], [b]) => a - b);
  return spans;
}

export function replaceLinks(text: string, shape: LinkShape, replace: (title: string, target: string, at: number) => string | null, inside?: string): string {
  // `inside` is the wider text `text` was cut from, when its positions
  // still line up (a prefix): code spans and escapes are judged against
  // it, so a run whose closer sits past `text`'s end still reads as the
  // code it is.
  const judged = inside ?? text;
  const titleStops = seeker(text, (c) => c === ']' || (shape.titleStopsAtNewline && c === '\n'));
  const targetStops = seeker(text, (c) => c === ')' || (shape.targetStopsAtSpace && isSpace(c)));
  // With nesting asked for, a part ends at the close mark paired with
  // its own open, so the open's answer is just its match (one pass
  // builds the table). An unmatched open is no link: skip to the next
  // "[".
  let inCode: ((p: number) => boolean) | undefined;
  if (shape.skipCodeSpans) {
    let mask = inside !== undefined && shape.codeMask !== undefined && shape.codeMask.length >= judged.length
      ? shape.codeMask
      : undefined;
    if (mask === undefined) {
      mask = new Uint8Array(judged.length);
      for (const [a, b] of codeSpans(judged)) mask.fill(1, a, b);
    }
    inCode = (p) => mask![p] === 1;
  }
  // A mark behind an odd run of backslashes is escaped, not a mark —
  // for shapes that ask. The mask is one pass, so a backslash run costs
  // its own length.
  const esc = shape.honorEscapes ? escapedMask(judged) : undefined;
  const skip = esc || inCode ? (i: number): boolean => esc?.[i] === 1 || (inCode?.(i) ?? false) : undefined;
  let brackets: Int32Array | undefined;
  let parens: Int32Array | undefined;
  const titleEnd = shape.titleNestsBrackets ? (from: number) => (brackets ??= pairMatch(text, '[', ']', skip))[from - 1]! : titleStops;
  const targetEnd = shape.targetNestsParens ? (from: number) => (parens ??= pairMatch(text, '(', ')', skip))[from - 1]! : targetStops;
  // With <> targets on, the link's own ')' is parsed the markdown way —
  // its seekers keep every candidate's read to its own span.
  const linkSeek = shape.targetAngleBrackets
    ? {
        gt: seeker(text, (c) => c === '>'),
        dq: seeker(text, (c) => c === '"'),
        sq: seeker(text, (c) => c === "'"),
        pc: seeker(text, (c) => c === ')'),
      }
    : undefined;
  const linkEnd = (from: number): number =>
    !linkSeek || (shape.fuel !== undefined && shape.fuel.left <= 0) ? -1 : linkTargetEnd(text, from, skip, linkSeek, shape.fuel);
  let out = '';
  let copied = 0;
  for (let p = text.indexOf('['); p >= 0; ) {
    if (skip?.(p)) { p = text.indexOf('[', p + 1); continue; }
    const q = titleEnd(p + 1);
    if (q < 0) {
      if (!shape.titleNestsBrackets) break; // no "]" after this "[", nor after any later one
      p = text.indexOf('[', p + 1);
      continue;
    }
    const titleLen = q - p - 1;
    let r = -1;
    if (text[q] === ']' && text[q + 1] === '(' && titleLen >= shape.titleMin && titleLen <= shape.titleMax) {
      if (shape.targetAngleBrackets) {
        // The target — a <…> run can hold spaces and lone parens — then
        // an optional quoted title, then the closing ")". Quotes hide
        // parens a pair table would take for the link's own.
        r = linkEnd(q + 2);
        // A parse that failed found no link — the pair table's weaker
        // read would take a quoted title's trailing words for the
        // link's own marks. Only a caller with no fuel at all asks it.
        if (r < 0 && shape.fuel === undefined) r = targetEnd(q + 2);
      } else { r = targetEnd(q + 2); if (shape.fuel !== undefined && r > 0) shape.fuel.left -= r - q; }
    }
    if (r >= 0 && text[r] === ')' && r - q - 2 >= shape.targetMin) {
      const rep = replace(text.slice(p + 1, q), text.slice(q + 2, r), p);
      // Null: not a link, so the marks stay written — and the scan goes
      // on inside them, where a real link can still sit.
      if (rep === null) { p = text.indexOf('[', p + 1); continue; }
      out += text.slice(copied, p) + rep;
      copied = r + 1;
      p = text.indexOf('[', r + 1);
    } else p = text.indexOf('[', p + 1);
  }
  return copied ? out + text.slice(copied) : text;
}

// The first index at or after `from` whose character passes `stop`, or -1.
// Asked with `from` never going back, it remembers the last answer, so the
// text is read once however often it's asked.
export function seeker(text: string, stop: (c: string) => boolean): (from: number) => number {
  let lo = 0;
  let at = -2; // nothing known yet
  return (from) => {
    if (at !== -2 && from >= lo && (at === -1 || from <= at)) return at;
    let i = from;
    while (i < text.length && !stop(text[i]!)) i++;
    lo = from;
    at = i < text.length ? i : -1;
    return at;
  };
}

// The captures of `/url\(\s*["']?([^"')]+)["']?\s*\)/gi`, in order, as
// matchAll gave them (a review page's stylesheet references, review-media.ts).
// As a regex, `url(` and a long run of spaces with no `)` made it try every
// split of the run between its `\s*` and the capture, at every `url(`
// (Daybreak, 7 Nov 2026). Here each `url(` is settled by a few forward-only
// searches (seeker), the cases the regex's backtracking reaches:
// - after the spaces, a quote: the value runs from after it to the next
//   quote or `)`; then `)`, or a quote, spaces and `)`;
// - failing that (or a `)` straight after the spaces), the last space alone
//   is the value, if a quote, spaces and `)` or a `)` follow it;
// - after the spaces, anything else: the value runs from there to the next
//   quote or `)`, closed the same way.
// A match goes on after its `)`, a miss at the next `url(`.
export function cssUrlCaptures(text: string): string[] {
  const n = text.length;
  const isStop = (c: string) => c === '"' || c === "'" || c === ')';
  const isQuote = (c: string | undefined) => c === '"' || c === "'";
  // One seeker per place a search starts, so each one's `from` only moves forward.
  const notSpaceAfterOpen = seeker(text, (c) => !isSpace(c));
  const stopAfterQuote = seeker(text, isStop);
  const stopAfterSpaces = seeker(text, isStop);
  const closeAfterQuoted = seeker(text, (c) => !isSpace(c));
  const closeAfterBare = seeker(text, (c) => !isSpace(c));
  const closeAfterSpace = seeker(text, (c) => !isSpace(c));
  // Where the `)` is when the value ends at `e` (the next quote or `)`), or -1.
  const close = (e: number, after: (from: number) => number): number => {
    if (e < 0) return -1;
    if (text[e] === ')') return e;
    const r = after(e + 1);
    return r >= 0 && text[r] === ')' ? r : -1;
  };
  const out: string[] = [];
  const open = /url\(/gi;
  let resume = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    if (m.index < resume) continue;
    const s = m.index + 4;
    const w = notSpaceAfterOpen(s);
    if (w < 0) continue;
    let found: [number, number, number] | undefined; // value start, end, the `)`
    if (isQuote(text[w])) {
      const b = w + 1;
      if (b < n && !isStop(text[b]!)) {
        const e = stopAfterQuote(b);
        const r = close(e, closeAfterQuoted);
        if (r >= 0) found = [b, e, r];
      }
    } else if (text[w] !== ')') {
      const e = stopAfterSpaces(w);
      const r = close(e, closeAfterBare);
      if (r >= 0) found = [w, e, r];
    }
    // The last space as the value, then the quote or `)` at w.
    if (!found && w > s && (isQuote(text[w]) || text[w] === ')')) {
      const r = close(w, closeAfterSpace);
      if (r >= 0) found = [w - 1, w, r];
    }
    if (!found) continue;
    out.push(text.slice(found[0], found[1]));
    resume = found[2] + 1;
    open.lastIndex = resume;
  }
  return out;
}

// A target that is plainly a link's: a `//` scheme, a leading `/`, `#`,
// `?`, `./`, `../`, or `www.`. Those flatten wherever the "[" sits. Any
// other whitespace-free target (`docs/guide.md`, `LICENSE`, `a:1`, an
// empty one) flattens only when the "[" stands alone — start or not
// right after an ASCII word character — so `handlers[0](event)`,
// `arr[i](n/2)` and `fns[0](config.json)` stay written as the calls
// they are.
const LINK_STRONG = /^([a-z][a-z0-9+.-]*:\/\/|\/|#|\?|\.{1,2}\/|www\.)/i;

// A note row that was cut can end with a link's half-written stub —
// `[label](` plus its fragment. Its start, or -1. `[…]` inside the
// label still counts; a `(` inside the target counts too. A stub's "["
// must stand alone like a whole link's: a glued one (a word character
// right before it) only counts when the fragment reads as a real link
// would — a scheme, a path or anchor start, an app scheme, a `<…>` —
// or its label reads as prose, so the end of `handlers[0](…` and
// `arr[i + 1](…` isn't one.
// The fragment after "](" can hold balanced parens of its own — a cut
// inside `Mercury_(planet)?q=…` is still a stub's tail.
const LINK_STUB = /^\[((?:[^\][]|\[[^\]]*\])*)\]\(((?:[^\s()]|\([^()\s]*\))*\(?)$/;
// A stub's fragment can also hold blanks where the real target can —
// a `<…>` run, or the apps' own schemes: `[x](<docs/User Gui` and
// `[x](work:npm te` are half-written the same way.
const LINK_STUB_ROOMY = /^\[((?:[^\][]|\[[^\]]*\])*)\]\((<|(?:work|thread|review):)[^()\n]*\(?$/i;
const STUB_STRONG = /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?|\.{1,2}\/|www\.|<)/i;
export function linkStubEnd(text: string, inside?: string): number {
  // `inside` is the text the row was cut from, when its positions still
  // line up: a span's closer can sit past the cut, so marks are judged
  // against it where a caller has it. A window ahead of the row bounds
  // that judging's work however long `inside` is.
  const full = (inside ?? text).slice(0, text.length + 8 * 1024);
  const esc = escapedMask(full);
  const code = new Uint8Array(full.length);
  // The spans are the same pairing the flatten makes — an unmatched
  // run doesn't stop later ones of another length pairing off. A run
  // left unmatched might still close past what `full` shows, so when
  // `full` is a cut of a longer `inside`, from the first unmatched run
  // on the tail reads as code for this check — a `[…](…` inside keeps
  // its words rather than drop as a stub. When `full` is all of it
  // there's no closer to wait for and the run is plain text.
  for (const [a, b] of codeSpans(full)) code.fill(1, a, b);
  if ((inside ?? text).length > full.length) {
    for (const m of full.matchAll(/`+/g)) {
      if (esc[m.index]) continue;
      if (!code[m.index]) { code.fill(1, m.index); break; }
    }
  }
  const stubSeek = { gt: seeker(full, (c) => c === '>'), dq: seeker(full, (c) => c === '"'), sq: seeker(full, (c) => c === "'"), pc: seeker(full, (c) => c === ')') };
  const stubSkip = (q: number): boolean => esc[q] === 1 || code[q] === 1;
  for (let p = text.indexOf('['); p >= 0; p = text.indexOf('[', p + 1)) {
    // An escaped or in-code "[" is text, not a stub's start.
    if (esc[p] || code[p]) continue;
    const tail = text.slice(p);
    const m = LINK_STUB.exec(tail) ?? LINK_STUB_ROOMY.exec(tail);
    if (!m) continue;
    // A blank-labelled link is written to stay — cutting it would leave
    // the row just its mark. And a scrub mask's label before ordinary
    // parens is words, not a half-written link — the flatten keeps it
    // (sync.test seq 26), so the stub check does too; before a real
    // target it's still a stub.
    if (!m[1]!.trim()) continue;
    if (/^REDACTED/.test(m[1]!.trim()) && !STUB_STRONG.test(m[2]!)) continue;
    if (p > 0 && (/[A-Za-z0-9_$\\]/.test(text[p - 1]!) || (text[p - 1] === '.' && text[p - 2] === '?'))
      && !STUB_STRONG.test(m[2]!) && !loneLabel(m[1]!)) continue;
    // What the row hides can prove it was never a link — a ')' that
    // still isn't one, or a blank at depth 0 ending a bare target.
    // Still open at the window's edge stays a half-written link.
    const frag = p + m[0].indexOf('](') + 2;
    if (full.length > text.length) {
      if (linkTargetEnd(full, frag, stubSkip, stubSeek) >= 0) return p;
      let depth = 0, disproved = false;
      const roomy = /^(?:<|(?:work|thread|review):)/i.test(full.slice(frag, frag + 8));
      // Still open past this stays a half-written link either way — the
      // proof only matters close in, and a per-stub scan of the whole
      // window would be quadratic over a row of stubs.
      const last = Math.min(full.length, frag + 8 * 1024);
      for (let q = frag; q < last && !disproved; q++) {
        if (stubSkip(q)) continue;
        const c = full[q]!;
        if (c === '(') depth++;
        else if (c === ')') { if (depth === 0) disproved = true; else depth--; }
        else if (depth === 0 && !roomy && isSpace(c)) disproved = true;
      }
      if (disproved) continue;
    }
    return p;
  }
  return -1;
}

// A glued "[" (a word character right before it) still counts as alone
// when its label reads as prose — words of letters and digits parted by
// single spaces, `a[the guide](x)` — so `arr[i + 1](n)` and
// `fns[a, b](x)` keep their brackets.
const loneLabel = (title: string): boolean =>
  /\s/.test(title) && !/[^\p{L}\p{N}\s'’._—–-]/u.test(title) && title.split(' ').every((w) => /[\p{L}\p{N}]/u.test(w));

// A flattened link's label, with its escaped marks read as the marks —
// a chip's `\[share\]` shows as `[share]` — except inside a code span,
// where a backslash is just a character.
const unescapeLabel = (title: string): string => {
  if (!title.includes('\\')) return title;
  const code = new Uint8Array(title.length);
  for (const [a, b] of codeSpans(title)) code.fill(1, a, b);
  return title.replace(/\\([[\]\\])/g, (m, ch: string, off: number) => (code[off] ? m : ch));
};

// The same, but as private sentinels — the label's own marks can't be
// read as a fresh link's by a later pass of the same `once` while
// they're parked (a chip's `\[` is the user's letter, not a mark). The
// outer loop restores them before it runs again, on purpose — a row's
// escapes flatten to a fixed point whichever order the marks resolve
// in, so an escaped `[b](c)` does come back readable and flatten.
const OPEN_MARK = '\uE000', CLOSE_MARK = '\uE001', BS_MARK = '\uE002';
const parkedEscapes = (title: string): string => {
  if (!title.includes('\\')) return title;
  const code = new Uint8Array(title.length);
  for (const [a, b] of codeSpans(title)) code.fill(1, a, b);
  return title.replace(/\\([[\]\\])/g, (m, ch: string, off: number) => (code[off] ? m : ch === '[' ? OPEN_MARK : ch === ']' ? CLOSE_MARK : BS_MARK));
};

// The flatten's own call on a candidate: the label it becomes, or null
// when the marks stay as written. Spaces and <> are marks around the
// real target — a wrapped one can hold spaces and still carry a title
// (`<a b> "t"`) — and an optional title (`guide.md "Guide"`) isn't part
// of it either. "Lone" asks for an ASCII word character, so CJK prose
// can sit next to a link: `詳しくは[x](y)`; a label that reads as prose
// (`a[the guide](x)`) counts alone even glued.
function judgeLink(src: string, title: string, target: string, at: number, parked: boolean): string | null {
  // A label can't reach across a paragraph break — two paragraphs'
  // words aren't one link's.
  if (/\r?\n[ \t]*\r?\n|[\u2028\u2029]/.test(title)) return null;
  const t2 = target.trim();
  const wrapped = /^<((?:\\[\s\S]|[^>\n\\])*)>(?:\s+["'(][\s\S]*)?$/.exec(t2);
  const raw = wrapped ? wrapped[1]! : t2;
  const tgt = wrapped ? raw : (() => {
    // A bare target's own parens can't open a title — the split counts
    // only where what would be left balances (`a(foo "bar")` keeps its
    // marks rather than drop its target for a fake title).
    const t = /^(\S+)\s+["'(][\s\S]*$/.exec(raw)?.[1];
    if (t === undefined) return raw;
    // Escaped parens are the target's own characters (`docs/Guide\).md`),
    // not depth — count only the bare ones.
    let d = 0;
    for (let k = 0; k < t.length; k++) {
      const c = t[k]!;
      if (c === '\\') { k++; continue; }
      if (c === '(') d++;
      else if (c === ')' && --d < 0) return raw;
    }
    return d === 0 ? t : raw;
  })();
  const glued = at > 0 && (/[A-Za-z0-9_$]/.test(src[at - 1]!)
    // `handlers?.[name](event)` — an optional call's index, not marks.
    || (src[at - 1] === '.' && src[at - 2] === '?'));
  const lone = !glued || loneLabel(title);
  const any = tgt === '' || /^\S+$/.test(tgt) || wrapped !== null;
  const own = /^(?:work|thread|review):/i.test(t2);
  // A path's last leg carrying a file's `.ext` (`docs/guide.md`) is
  // plainly a link's too — the leg starts with a letter, so a sum's
  // `arr[i](n/2.0)` still isn't, nor `fns[0](x)`.
  // A `.ext` last leg counts with its query or anchor off — `guide.md#x`
  // is the file's link the same way `guide.md` is.
  const strong = LINK_STRONG.test(tgt) || /\/[A-Za-z_][^\s/]*\.[^\s/.]{1,8}$/.test(tgt.split(/[?#]/, 1)[0]!);
  // A scrub mask like [REDACTED] before "(prod)" is words — but before
  // an unmistakable target the label is the mask's own and the row
  // still gets it.
  if (/^REDACTED/.test(title.trim()) && wrapped === null && !own && !strong) return null;
  // Any link needs a well-formed target — a bare one can't hold spaces
  // (`[x](https://a/b c)` stays words). A <…> target or one of the
  // app's own schemes (work:, thread:, review: — the apps take blanks
  // inside those parens) is marked enough to flatten even glued; a bare
  // one asks "lone".
  if (!own && !(any && (wrapped !== null || strong || lone))) return null;
  const label = parked ? parkedEscapes(title) : unescapeLabel(title);
  // A label that's all blanks is a link written to stay — keep its
  // words rather than leave the row a hole.
  if (!label.trim()) return null;
  // A label glued to a word reads as part of it — give it a space, so
  // `Read[the guide](x)` doesn't come out `Readthe`.
  return (glued && /^[\p{L}\p{N}]/u.test(label) ? ' ' : '') + label;
}

// Every `[label](target)` link flattened to its label until none are
// left, nested ones included — a link inside the marks of words kept as
// written is found by the scan itself, not by recursing. For text that
// must hold no markdown links at all, like a note's plain words. Each
// pass is a scan over the input, and a stubborn candidate can read its
// share again, so the work above LINK_LABELS_MAX is left as written;
// callers keep their input far under it (a title or an excerpt).
// `inside` is the wider text the input was cut from, when its positions
// still line up (a prefix) — code spans and escapes are judged against
// it so a run whose closer sits past the bound still reads as code.
const LINK_LABELS_MAX = 16 * 1024;
export function linkLabels(text: string, inside?: string, used?: { n: number }): string {
  let head = text.length > LINK_LABELS_MAX ? text.slice(0, LINK_LABELS_MAX) : text;
  const tail = text.slice(head.length);
  // One purse for every scan the whole call runs: a candidate costs up
  // to its own bound to rule out, and the passes multiply, so the
  // failing ones drain a shared allowance rather than re-read the text
  // a thousand times over. Out of fuel, a candidate just isn't a link.
  const fuel = { left: 512 * 1024 };
  // The window the code and escape calls are made on — `inside` where
  // the caller has it, the input itself where not. The caller keeps the
  // input a prefix of it, so the positions still line up.
  const judged = inside ? inside.slice(0, Math.min(inside.length, head.length + 32 * 1024)) : head;
  const esc = escapedMask(judged);
  // A quoted title can carry a backtick as a letter — a span that opens
  // inside a link's own marks is no span — but pairing runs before the
  // links are known reads it as one: it hides the link's marks and
  // un-makes the real span after it. The links are found first with
  // code judged leniently (a run covering a candidate counts only when
  // it opens before the candidate's own "["), then their runs sit out
  // the real pairing — the title's run can't hide the link or keep the
  // real code after it from closing.
  // A link that sits inside another's fake span only shows once that
  // span's marks are exempted — so the scan runs to a fixed point:
  // each round exempts the runs inside the links found so far, and a
  // round that finds none is the last.
  const inLink = new Uint8Array(judged.length);
  // Ticks are exempted only inside a confirmed link's marks: its own label may
  // hold real code, whose ticks must still pair so the label stays readable.
  const inMarks = new Uint8Array(judged.length);
  const preSeek = { gt: seeker(judged, (c) => c === '>'), dq: seeker(judged, (c) => c === '"'), sq: seeker(judged, (c) => c === "'"), pc: seeker(judged, (c) => c === ')') };
  const cover = new Int32Array(judged.length);
  for (let rounds = 0; rounds < 8 && fuel.left > 0; rounds++) {
    cover.fill(-1);
    for (const [a, b] of codeSpans(judged, (p) => inMarks[p] === 1)) cover.fill(a, a, Math.min(b, judged.length));
    // The bracket pairing too reads this round's spans — a "[" inside
    // code isn't the label's mate, nor is a "]" inside it a link's end.
    const escBrackets = pairMatch(judged, '[', ']', (p) => esc[p] === 1 || cover[p]! >= 0);
    let found = 0;
    for (let i = judged.indexOf(']('); i >= 0 && i < head.length && fuel.left > 0; i = judged.indexOf('](', i + 1)) {
      if (inLink[i]) continue;
      const open = escBrackets[i];
      // A "[" inside a current span is code's own — or sits inside a
      // span a later round settles. And a "](" inside one isn't a
      // candidate's marks either: inside real code it's no link's, and
      // inside a label's own code run the "]" doesn't close the label.
      if (open < 0 || inLink[open] || cover[open]! >= 0 || cover[i]! >= 0) continue;
      const own = (p: number): boolean => esc[p] === 1 || (cover[p]! >= 0 && cover[p]! < open);
      const end = linkTargetEnd(judged, i + 2, own, preSeek, fuel);
      // Judging reads the label too — nested labels re-read their
      // share of it per candidate, so it spends from the purse.
      fuel.left -= i - open;
      if (end >= 0 && judgeLink(judged, judged.slice(open + 1, i), judged.slice(i + 2, end), open, false) !== null) {
        for (let p = open; p <= end; p++) inLink[p] = 1;
        for (let p = i; p <= end; p++) inMarks[p] = 1;
        found++;
      }
    }
    if (found === 0) break;
  }
  const code = new Uint8Array(judged.length);
  for (const [a, b] of codeSpans(judged, (p) => inMarks[p] === 1)) code.fill(1, a, b);
  const skip = (p: number): boolean => esc[p] === 1 || code[p] === 1;
  const seek = { gt: seeker(judged, (c) => c === '>'), dq: seeker(judged, (c) => c === '"'), sq: seeker(judged, (c) => c === "'"), pc: seeker(judged, (c) => c === ')') };
  const brackets = pairMatch(judged, '[', ']', skip);
  // A link that opens in the input but only closes in `inside` still
  // gives its label — the flatten's reach stretches to its ')' where the
  // window has it, so a bound that lands inside a URL doesn't read as an
  // unclosed link's stub. `inside === head` has nothing past the bound
  // to reach for.
  if (!tail && inside && inside !== head && inside.startsWith(head)) {
    let reach = head.length;
    for (let i = judged.indexOf(']('); i >= 0 && i < head.length && fuel.left > 0; i = judged.indexOf('](', i + 1)) {
      if (skip(i)) continue;
      const end = linkTargetEnd(judged, i + 2, skip, seek, fuel);
      const open = brackets[i];
      // `reach` is exclusive — a link whose ")" is the first char past
      // the bound still needs the window grown by one — and it only
      // grows for a link that would actually flatten: borrowing chars
      // for one the judge refuses would leave them in the output.
      if (end >= 0 && open >= 0 && end + 1 > reach && judgeLink(judged, judged.slice(open + 1, i), judged.slice(i + 2, end), open, false) !== null)
        reach = Math.min(end + 1, judged.length);
    }
    if (reach > head.length) head = judged.slice(0, reach);
  }
  // `used` says how far into `inside` the flatten reached — borrowed
  // words are read, not cut, so the caller can tell a row kept whole
  // from one a bound left part of.
  if (used !== undefined) used.n = tail.length ? text.length : head.length;
  // Text that already carries the escape sentinels can't park behind
  // them — rare custom-glyph input falls back to unescaping a label as
  // it flattens, whose marks may then re-parse.
  const parked = !/[\uE000-\uE002]/.test(head);
  // Code in the input stays code however the flatten rewrites around
  // it: every letter inside a span — as `inside` sees the spans, so a
  // closer past the bound still counts — parks behind a sentinel until
  // the whole loop settles, and its marks can't re-parse as links on a
  // later pass (whose positions no longer line up with `inside`). The
  // sentinels are codepoints the input doesn't use, so input that does
  // carry private-use letters still parks.
  let work = head;
  const codeBack: string[] = [];
  const codeSent = new Set<string>();
  if (code.includes(1)) {
    const mask = code;
    const taken = new Set(head);
    const sent = new Map<string, number>();
    const chars = head.split('');
    let next = 0xe100, ok = true;
    for (let i = 0; i < chars.length && ok; i++) {
      if (!mask[i]) continue;
      let s = sent.get(chars[i]!);
      if (s === undefined) {
        while (next <= 0xf8ff && taken.has(String.fromCharCode(next))) next++;
        if (next > 0xf8ff) { ok = false; break; }
        s = next;
        sent.set(chars[i]!, s);
        codeBack[s - 0xe100] = chars[i]!;
        codeSent.add(String.fromCharCode(s));
        next++;
      }
      chars[i] = String.fromCharCode(s);
    }
    if (ok) work = chars.join('');
  }
  const unCode = (s: string): string => (codeSent.size ? s.replace(/[\uE100-\uF8FF]/g, (c) => (codeSent.has(c) ? codeBack[c.charCodeAt(0) - 0xe100]! : c)) : s);
  const shape: LinkShape = { titleStopsAtNewline: false, titleMin: 1, titleMax: Infinity, targetStopsAtSpace: false, targetMin: 0, targetNestsParens: true, titleNestsBrackets: true, skipCodeSpans: true, targetAngleBrackets: true, honorEscapes: true, codeMask: code, fuel };
  const once = (s: string, judge?: string): string => {
    let cur = s;
    for (let passes = 0; ; ) {
      const src = cur;
      // Every pass re-reads the line — nesting peels a level a pass, so
      // the linear work counts against the purse too.
      fuel.left -= src.length;
      const t = replaceLinks(src, shape, (title, target, at) => judgeLink(src, title, target, at, parked), passes === 0 ? judge : undefined);
      if (t === src || ++passes === 64)
        return parked ? t.replaceAll(OPEN_MARK, '[').replaceAll(CLOSE_MARK, ']').replaceAll(BS_MARK, '\\') : t;
      cur = t;
    }
  };
  let cur = work;
  for (let reps = 0; ; ) {
    // `inside` only aligns while the words still do — a rewritten pass
    // shifts positions, so only the first one judges escapes against it
    // (the spans it saw are already parked). Restoring sentinels can
    // hand back a readable link (`[b](c)`), so run again until the
    // words stop changing and the result is flat wherever it's
    // flattened next; the parked code letters come back only then.
    // Rep 0's first pass is the only one whose positions still line up
    // with `judged` — that's where its masks (and the code mask links
    // were exempted from) apply; later passes judge the rewritten text
    // for themselves.
    const judge = reps === 0 ? judged : undefined;
    const next = once(cur, judge);
    if (next === cur || ++reps === 16) return unCode(next) + tail;
    cur = next;
  }
}

// One pass of the flatten over the line's squashed words — the excerpt's
// source and a note's title both go through it, so both judge the same
// text. linkLabels bounds itself, so no bound is taken here.
// One space per run of whitespace — but a leftover link's marks keep
// their line breaks: a blank line inside one is what keeps it words,
// and folding it to a space would draw a link the words never had, one
// the next flatten pass would take.
export function squashWords(s: string): string {
  const esc = escapedMask(s);
  const code = new Uint8Array(s.length);
  const marks = new Uint8Array(s.length);
  for (const [a, b] of codeSpans(s)) {
    code.fill(1, a, b);
    marks.fill(1, a, b);
  }
  const skip = (p: number): boolean => esc[p] === 1 || code[p] === 1;
  const brackets = pairMatch(s, '[', ']', skip);
  const parens = pairMatch(s, '(', ')', skip);
  // Code and a leftover link's marks keep their line breaks: a blank
  // line inside one is what keeps it words, and folding it to a space
  // would draw a link the words never had — one the next flatten pass
  // would take. A shape the parser refuses still bounds its marks by
  // the brackets alone.
  const fuel = { left: 256 * 1024 };
  const seek = { gt: seeker(s, (c) => c === '>'), dq: seeker(s, (c) => c === '"'), sq: seeker(s, (c) => c === "'"), pc: seeker(s, (c) => c === ')') };
  for (let i = s.indexOf(']('); i >= 0 && fuel.left > 0; i = s.indexOf('](', i + 1)) {
    if (skip(i)) continue;
    const open = brackets[i];
    if (open < 0) continue;
    let end = linkTargetEnd(s, i + 2, skip, seek, fuel);
    if (end < 0) end = parens[i + 1];
    if (end >= 0) marks.fill(1, open, end + 1);
  }
  // A fence is a fence only on a line of its own — the break that puts
  // one at a line's edge goes with it, or the collapse would un-fence
  // the code and the next pass would take the "link" inside.
  // The edge is read off a snapshot — a kept break isn't itself an edge,
  // or a blank run next to a mark would all stay. A kept "\r" still
  // keeps the "\n" of its pair: the two are one break.
  const around = marks.slice();
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if ((c === '\n' || c === '\r')
      && (around[i - 1] === 1 || around[i + 1] === 1 || (c === '\n' && s[i - 1] === '\r' && marks[i - 1] === 1))) marks[i] = 1;
  }
  let out = '', blank = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (!isSpace(c)) { out += c; blank = false; continue; }
    if (marks[i] && (c === '\n' || c === '\r')) { out += c; blank = false; }
    else if (!blank) { out += ' '; blank = true; }
  }
  return out;
}

export function flatWords(s: string, inside?: string, used?: { n: number }): string {
  // The links are judged on the written whitespace — a blank line the
  // collapse would hide can be the very thing that breaks one — then
  // the words collapse for the row, the collapse itself careful not to
  // draw one back. `inside` is the wider text `s` was cut from, so a
  // link's closer can still be reached past the bound.
  return squashWords(linkLabels(s, inside ?? s, used));
}

// The excerpt a split note carries: the words, links flattened on the
// whole collapsed line (a code span that closes past the cut still
// counts as code), a cut that never splits a secret, a half-written
// link's stub dropped, a code span the cut opened closed again, and
// one more flatten so the row is the fixed point sync will also find.
export function splitExcerpt(text: string, limit: number): { excerpt: string } {
  const words = text.trimStart();
  const bounded = words.slice(0, safeEnd(words, LINK_LABELS_MAX));
  const usage = { n: 0 };
  let firstFlat = true;
  const flattened = safeTransform(bounded, (s) => {
    const u = { n: 0 };
    const out = flatWords(s, words, u);
    // safeTransform can run the rewrite again on the masked text, whose
    // reach reports a shorter read — only the first call's count is
    // this input's.
    if (firstFlat) { usage.n = u.n; firstFlat = false; }
    return out;
  });
  // A flatten that left only blanks keeps the written words as the
  // preview, not a "Picture" — the safe prefix of them, never a raw
  // slice that could end mid-secret. When nothing was safe to keep the
  // row comes out as the cut's mark alone.
  const source = flattened.trim() ? flattened : bounded;
  const squashed = safeTransform(source, squashWords).trim();
  // Nothing safe to keep can still preview as the words' own start —
  // but never a raw slice of them, whose end could sit mid-secret past
  // the cut's read: the whole words go in, and the cut's masked
  // fallback is what shows.
  const row = cutSafely(squashed || words, limit, '…');
  // A link the bounds or the cut left half-written ends the excerpt as
  // `[label](` plus its mark: drop the stub — but only where something
  // was really cut (the cut's own mark doesn't count), and only where
  // cutting there wouldn't split a secret, which the plain cut never
  // did.
  const cut = bounded.length < words.length || (usage.n > 0 ? usage.n : bounded.length) < words.length || squashed.length > limit;
  // Code spans and escapes are judged on the uncut row while its
  // positions still line up — a span's closer can sit past the cut, and
  // a blank label can leave the flattened line starting with a blank
  // the row's own trim drops, so judge against the same leading edge.
  const rowBase = row.endsWith('…') ? row.slice(0, -1) : row;
  const srcT = source.trimStart();
  const inside = srcT.startsWith(rowBase) ? srcT : undefined;
  const stubAt = cut ? linkStubEnd(row, inside) : -1;
  // Where cutting at the stub's own start would split a secret the
  // mask spans wider, the cut backs off to the nearer safe end — the
  // half-written marks never stay on the row.
  const trimmed = stubAt >= 0 ? row.slice(0, safeEnd(row, stubAt)).trimEnd() : row;
  // Something was cut, so the row says so — a bound the flatten made
  // cheap to keep under the limit still reads as a part, not the whole.
  const stubbed = cut && !trimmed.endsWith('…')
    ? trimmed.length >= limit ? trimmed.slice(0, safeEnd(trimmed, limit - 1)).trimEnd() + '…' : trimmed + '…'
    : trimmed;
  // A cut through a code span closes it, so the same backticks guard
  // the same words on every surface — but only where something was
  // cut, and only when the run really opens a span: one straddling the
  // cut in the uncut text. The mark stays inside the bound and the
  // rewrite stays inside the mask check like every other.
  const spanAtCut = cut && inside !== undefined
    ? codeSpans(inside).find(([a, b]) => a < rowBase.length && rowBase.length < b)
    : undefined;
  let run = 0;
  if (spanAtCut !== undefined) while (inside![spanAtCut[0] + run] === '`') run++;
  const closed = run
    ? safeTransform(stubbed, (s) => {
        const head = s.endsWith('…') ? s.slice(0, -1) : s;
        const a = spanAtCut![0];
        const room = limit - run - 1;
        // The open run stays whole and inside the bound — one that can't
        // take the plain cut, which holds no half-shown run a trailing
        // mark would only read as opening.
        if (a + run > head.length || a + run > room) return head.slice(0, safeEnd(head, Math.min(head.length, limit - 1))).trimEnd() + '…';
        // The open run must fit inside a safe cut — where the mask
        // can't reach past it, take the plain cut rather than split a
        // secret at the run's own edge.
        const cap = safeEnd(head, Math.min(head.length, room));
        if (cap < a + run) return head.slice(0, safeEnd(head, Math.min(head.length, limit - 1))).trimEnd() + '…';
        let end = cap;
        if (end > 0 && end < head.length && (head.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
        let out = head.slice(0, end).trimEnd();
        // Nothing shown past the open run drops the run itself — closing
        // on air would read as a fresh opener — and a cut that ends
        // mid-run drops the half run so the closer can't merge into it
        // and come out the wrong length.
        if (out.length <= a + run) return head.slice(0, a).trimEnd() + '…';
        if (out.endsWith('`')) {
          let r = out.length;
          while (r > 0 && out[r - 1] === '`') r--;
          out = out.slice(0, r);
        }
        return out + '`'.repeat(run) + '…';
      })
    : stubbed;
  // Sync flattens the row it gets, so give it a fixed point: a link a
  // half-shown code span still held flattens here, not there — another
  // Mac's and the phone's note then match this one's. A rewrite the
  // mask check refuses keeps the plain cut instead, and there the two
  // can differ (the others get the same words flattened and masked).
  // No `inside` means the code spans can't be judged — leave the row
  // as written for sync to flatten with its wider window. `closed` can
  // carry marks the cut appended past the row's own end, but those sit
  // past the prefix the two share — no link marks live there, so the
  // overlap still judges true.
  const flatClosed = inside !== undefined ? safeTransform(closed, (s) => linkLabels(s, inside)) : closed;
  const excerpt = (flatClosed.trim() ? flatClosed : closed) || 'Picture';
  return { excerpt };
}

// The two notes a split emits, built and judged once for the runner and
// the mock alike — a limit or a shape that changes there must not drift
// here. `flat` marks a note whose words are the flatten's fixed point
// already (or the written form a blank-label flatten deliberately kept),
// so sync takes them without another pass; a note a refused mask check
// left link-shaped goes without it.
export function splitNotes(text: string, title: string, limit: number): { noteTo: string; noteFrom: string; flatTo: boolean; flatFrom: boolean } {
  const { excerpt } = splitExcerpt(text, limit);
  const shaped = safeTransform(title, flatWords);
  const t = safeTransform(shaped, squashWords).trim() || 'the other thread';
  // Flatten the assembled note too: a fence that opened the excerpt
  // loses its line edge inside the quote, so the note is judged in the
  // context it ships in — the fixed point every other machine finds.
  // The same mask check guards it: a refused rewrite keeps the
  // link-shaped words, `flat` stays off, and sync flattens them in the
  // masked context like it always has.
  // A fence that opens the excerpt keeps its line edge in the quote —
  // off the line's edge it stops being a fence, and the code inside it
  // would read as links to flatten.
  const quoted = /^(`{3,}|~{3,})/.test(excerpt) ? `“\n${excerpt}”` : `“${excerpt}”`;
  const noteTo = safeTransform(`Split a queued message into its own thread: ${quoted}`, linkLabels);
  const noteFrom = safeTransform(`Split from ${t}: this message was queued behind another turn there.`, linkLabels);
  return { noteTo, noteFrom, flatTo: linkLabels(noteTo) === noteTo, flatFrom: linkLabels(noteFrom) === noteFrom };
}
