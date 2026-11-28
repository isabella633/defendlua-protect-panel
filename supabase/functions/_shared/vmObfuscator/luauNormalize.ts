// Lightweight Luau -> Lua 5.1 source normalization for the VM parser.
// Types are erased, compound assignments are expanded, interpolated strings
// become concatenation, and continue is tagged so the parser can restore it as
// a distinct AST statement. No original source is emitted by the VM build.

interface Token {
  value: string;
  start: number;
  end: number;
  line: number;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface NormalizedLuau {
  code: string;
}

const CONTINUE_TAG = "--[[__DL_CONTINUE__]]";
const COMPOUND: Record<string, string> = {
  "+=": "+",
  "-=": "-",
  "*=": "*",
  "/=": "/",
  "%=": "%",
  "^=": "^",
  "..=": "..",
};

function longBracketAt(source: string, index: number): RegExpExecArray | null {
  return /^\[(=*)\[/.exec(source.slice(index));
}

function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const advance = (text: string) => {
    for (let n = 0; n < text.length; n++) if (text[n] === "\n") line++;
    i += text.length;
  };

  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) {
      const m = /^\s+/.exec(source.slice(i))!;
      advance(m[0]);
      continue;
    }
    if (source.startsWith("--", i)) {
      const long = longBracketAt(source, i + 2);
      if (long) {
        const bodyStart = i + 2 + long[0].length;
        const close = source.indexOf(`]${long[1]}]`, bodyStart);
        advance(source.slice(i, close < 0 ? source.length : close + long[1].length + 2));
      } else {
        const end = source.indexOf("\n", i + 2);
        advance(source.slice(i, end < 0 ? source.length : end));
      }
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === "\\") j += 2;
        else if (source[j] === c) { j++; break; }
        else j++;
      }
      const value = source.slice(i, Math.min(j, source.length));
      tokens.push({ value, start: i, end: i + value.length, line });
      advance(value);
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === "\\") j += 2;
        else if (source[j] === "`") { j++; break; }
        else j++;
      }
      const value = source.slice(i, Math.min(j, source.length));
      tokens.push({ value, start: i, end: i + value.length, line });
      advance(value);
      continue;
    }
    const long = longBracketAt(source, i);
    if (long) {
      const close = source.indexOf(`]${long[1]}]`, i + long[0].length);
      const value = source.slice(i, close < 0 ? source.length : close + long[1].length + 2);
      tokens.push({ value, start: i, end: i + value.length, line });
      advance(value);
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i))!;
      tokens.push({ value: m[0], start: i, end: i + m[0].length, line });
      advance(m[0]);
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(source[i + 1] || ""))) {
      const m = /^(?:0[xX][0-9A-Fa-f_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)/.exec(source.slice(i));
      if (m) {
        tokens.push({ value: m[0], start: i, end: i + m[0].length, line });
        advance(m[0]);
        continue;
      }
    }
    const op = ["...", "..=", "::", "+=", "-=", "*=", "/=", "%=", "^=", "->", "==", "~=", "<=", ">=", "..", "//"]
      .find((candidate) => source.startsWith(candidate, i)) || c;
    tokens.push({ value: op, start: i, end: i + op.length, line });
    advance(op);
  }
  return tokens;
}

function blank(source: string, start: number, end: number): string {
  return source.slice(start, end).replace(/[^\r\n]/g, " ");
}

function isContinuation(previous: Token | undefined, current: Token): boolean {
  if (!previous) return true;
  return ["|", "&", "->", ",", "=", "(", "{", "["].includes(previous.value) ||
    ["|", "&", "->"].includes(current.value);
}

// Return the token index immediately after a type. Delimiters belonging to the
// surrounding expression/signature are not consumed.
function typeEnd(tokens: Token[], start: number, stops: Set<string>): number {
  let round = 0, square = 0, curly = 0, angle = 0;
  let previous = tokens[start - 1];
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    const v = token.value;
    const depth = round + square + curly + angle;
    if (depth === 0) {
      if (stops.has(v) || [";", "do", "then", "end"].includes(v)) return i;
      if (i > start && token.line > previous.line && !isContinuation(previous, token)) return i;
      if (i > start && ["+", "-", "*", "/", "%", "^", "..", "==", "~=", "<=", ">=", "<", ">"].includes(v)) return i;
    }
    if (v === "(") round++;
    else if (v === ")") { if (round === 0) return i; round--; }
    else if (v === "[") square++;
    else if (v === "]") { if (square === 0) return i; square--; }
    else if (v === "{") curly++;
    else if (v === "}") { if (curly === 0) return i; curly--; }
    else if (v === "<") angle++;
    else if (v === ">" && angle > 0) angle--;
    previous = token;
  }
  return tokens.length;
}

function decodeEscapes(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "\\") { out += raw[i]; continue; }
    const n = raw[++i];
    if (n === undefined) { out += "\\"; break; }
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "a") out += "\x07";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "v") out += "\v";
    else if (n === "\n") out += "\n";
    else out += n;
  }
  return out;
}

function quoteLua(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    .replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\0/g, "\\0")}"`;
}

function interpolatedString(raw: string): string {
  const body = raw.slice(1, -1);
  const parts: string[] = [];
  let literal = "";
  let i = 0;
  const flush = () => {
    if (literal) { parts.push(quoteLua(decodeEscapes(literal))); literal = ""; }
  };
  while (i < body.length) {
    if (body[i] === "\\") { literal += body.slice(i, i + 2); i += 2; continue; }
    if (body[i] !== "{") { literal += body[i++]; continue; }
    flush();
    let depth = 1;
    let j = i + 1;
    let quote = "";
    while (j < body.length && depth > 0) {
      const c = body[j];
      if (quote) {
        if (c === "\\") j += 2;
        else { if (c === quote) quote = ""; j++; }
        continue;
      }
      if (c === '"' || c === "'" || c === "`") { quote = c; j++; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      if (depth > 0) j++;
    }
    const expression = body.slice(i + 1, j);
    parts.push(`tostring(${normalizeLuau(expression).code})`);
    i = j + 1;
  }
  flush();
  return parts.length ? parts.join("..") : '""';
}

function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let code = source;
  let lastStart = source.length + 1;
  for (const edit of sorted) {
    if (edit.end > lastStart) continue; // contained in an erased type declaration
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
    lastStart = edit.start;
  }
  return code;
}

export function normalizeLuau(source: string): NormalizedLuau {
  const tokens = lex(source);
  const edits: Edit[] = [];
  const annotationColons = new Set<number>();

  // Function parameter and return annotations.
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].value !== "function") continue;
    let open = i + 1;
    while (open < tokens.length && tokens[open].value !== "(" && tokens[open].line === tokens[i].line) open++;
    if (open >= tokens.length || tokens[open].value !== "(") continue;
    let depth = 1;
    let close = open + 1;
    for (; close < tokens.length && depth > 0; close++) {
      const v = tokens[close].value;
      if (v === "(") depth++;
      else if (v === ")") depth--;
      else if (v === ":" && depth === 1) annotationColons.add(close);
    }
    const after = close;
    if (tokens[after]?.value === ":") annotationColons.add(after);
  }

  // Local and loop binding annotations.
  for (let i = 0; i < tokens.length; i++) {
    const v = tokens[i].value;
    if (!((v === "local" && tokens[i + 1]?.value !== "function") || v === "for")) continue;
    for (let j = i + 1; j < tokens.length; j++) {
      const t = tokens[j];
      if (["=", "in", "do", ";"].includes(t.value) || t.line !== tokens[i].line) break;
      if (t.value === ":") annotationColons.add(j);
    }
  }

  // Type aliases and assertions. These ranges can safely contain annotations.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const isExport = t.value === "export" && tokens[i + 1]?.value === "type";
    const isAlias = t.value === "type" && /^[A-Za-z_]/.test(tokens[i + 1]?.value || "") && tokens[i + 2]?.value === "=";
    if (isExport || isAlias) {
      const equal = isExport ? i + 3 : i + 2;
      if (tokens[equal]?.value !== "=") continue;
      const end = typeEnd(tokens, equal + 1, new Set([";"]));
      const endOffset = end > equal + 1 ? tokens[end - 1].end : tokens[equal].end;
      edits.push({ start: t.start, end: endOffset, text: blank(source, t.start, endOffset) });
      continue;
    }
    if (t.value === "::") {
      const end = typeEnd(tokens, i + 1, new Set([",", ")", "]", "}", "="]));
      if (end > i + 1) {
        const endOffset = tokens[end - 1].end;
        edits.push({ start: t.start, end: endOffset, text: blank(source, t.start, endOffset) });
      }
      continue;
    }
    if (t.value === ":" && annotationColons.has(i)) {
      const end = typeEnd(tokens, i + 1, new Set([",", ")", "="]));
      if (end > i + 1) {
        const endOffset = tokens[end - 1].end;
        edits.push({ start: t.start, end: endOffset, text: blank(source, t.start, endOffset) });
      }
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.value.startsWith("`")) {
      edits.push({ start: token.start, end: token.end, text: interpolatedString(token.value) });
    } else if (token.value === "continue") {
      edits.push({ start: token.start, end: token.end, text: `break${CONTINUE_TAG}` });
    } else if (COMPOUND[token.value]) {
      let first = i - 1;
      while (first >= 0 && tokens[first].line === token.line && ![";", "then", "do", "else", "repeat"].includes(tokens[first].value)) first--;
      const targetToken = tokens[first + 1];
      if (!targetToken || targetToken.line !== token.line) continue;
      const target = source.slice(targetToken.start, token.start).trim();
      if (!target || target.startsWith("local ")) continue;
      edits.push({ start: token.start, end: token.end, text: `= ${target} ${COMPOUND[token.value]}` });
    }
  }

  return { code: applyEdits(source, edits) };
}

export function restoreLuauStatements(ast: any, normalizedSource: string): void {
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const child of node) walk(child); return; }
    if (node.type === "BreakStatement" && Array.isArray(node.range)) {
      if (normalizedSource.slice(node.range[1]).startsWith(CONTINUE_TAG)) node.type = "ContinueStatement";
    }
    for (const key of Object.keys(node)) {
      if (key !== "loc" && key !== "range") walk(node[key]);
    }
  };
  walk(ast);
}
