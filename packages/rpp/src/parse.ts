// A lossless reader/writer for REAPER project files (.rpp).
//
// Same principle as AMR: never normalise what you are not changing. Every line
// keeps its original text, including indentation and quoting, so a parse ->
// serialize round-trip returns the file byte for byte. Edits replace specific
// nodes and leave the rest untouched.
//
// The .rpp grammar is simple: `<TAG ...` opens a block, `>` closes it, and every
// other line is `TAG value...` where the value may or may not be quoted.

export interface RppLine {
  type: 'line';
  /** the exact original line, indentation included */
  raw: string;
  tag: string;
  /** everything after the tag, verbatim (may be empty) */
  value: string;
}

export interface RppBlock {
  type: 'block';
  /** the exact original `<TAG ...` line */
  header: string;
  tag: string;
  children: RppNode[];
  /** the exact original closing line */
  close: string;
  /** lines after the closing line - only used on the root block */
  after: string[];
}

export type RppNode = RppLine | RppBlock;

const TAG_RE = /^<\s*([A-Za-z_][A-Za-z_0-9]*)/;

export function parseRpp(text: string): RppBlock {
  const lines = text.split('\n');
  let i = 0;

  const parseBlock = (): RppBlock => {
    const header = lines[i++];
    const m = TAG_RE.exec(header.trimStart());
    if (!m) throw new SyntaxError(`expected a block header, got "${header}"`);
    const block: RppBlock = { type: 'block', header, tag: m[1], children: [], close: '', after: [] };
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed === '>') {
        block.close = line;
        i++;
        return block;
      }
      if (trimmed.startsWith('<')) {
        block.children.push(parseBlock());
        continue;
      }
      i++;
      block.children.push(makeLine(line));
    }
    // Unterminated block: treat as if it were closed, so we can still report on it.
    block.close = `${indentOf(header)}>`;
    return block;
  };

  // REAPER never writes blank lines before the project header; skip any so a
  // hand-edited file still parses.
  while (i < lines.length && lines[i].trim() === '') i++;
  if (i >= lines.length) throw new SyntaxError('empty project file');

  const root = parseBlock();
  root.after = lines.slice(i);
  return root;
}

function makeLine(raw: string): RppLine {
  const body = raw.trim();
  const space = body.search(/\s/);
  const tag = space === -1 ? body : body.slice(0, space);
  const value = space === -1 ? '' : body.slice(space + 1);
  return { type: 'line', raw, tag, value };
}

export function serializeRpp(root: RppBlock): string {
  const out: string[] = [root.header];
  const walk = (node: RppNode) => {
    if (node.type === 'line') {
      out.push(node.raw);
      return;
    }
    out.push(node.header);
    for (const child of node.children) walk(child);
    out.push(node.close);
  };
  for (const child of root.children) walk(child);
  out.push(root.close);
  out.push(...root.after);
  return out.join('\n');
}

// ---------- navigation ------------------------------------------------------

export const indentOf = (raw: string): string => /^\s*/.exec(raw)![0];

export function blocksWith(block: RppBlock, tag: string): RppBlock[] {
  return block.children.filter((c): c is RppBlock => c.type === 'block' && c.tag === tag);
}

export function firstBlock(block: RppBlock, tag: string): RppBlock | undefined {
  return block.children.find((c): c is RppBlock => c.type === 'block' && c.tag === tag);
}

export function firstLine(block: RppBlock, tag: string): RppLine | undefined {
  return block.children.find((c): c is RppLine => c.type === 'line' && c.tag === tag);
}

/** Value of a line, with surrounding quotes removed. */
export function valueOf(block: RppBlock, tag: string): string | undefined {
  const line = firstLine(block, tag);
  return line ? unquote(line.value) : undefined;
}

export function numberOf(block: RppBlock, tag: string): number | undefined {
  const v = valueOf(block, tag);
  if (v === undefined) return undefined;
  const n = Number(v.split(/\s+/)[0]);
  return Number.isFinite(n) ? n : undefined;
}

export function unquote(value: string): string {
  const m = /^"(.*)"$/s.exec(value.trim());
  return m ? m[1] : value.trim();
}

/** REAPER quotes a value only when it has to; match that closely enough. */
export function quote(value: string): string {
  const needsQuotes = value === '' || /["\\\n]/.test(value) || /^\s|\s$/.test(value);
  return needsQuotes ? `"${value.replace(/"/g, "'")}"` : value;
}

/** Replace a line's value in place, keeping its tag and indentation. */
export function setLine(block: RppBlock, tag: string, value: string, opts: { quote?: boolean } = {}): void {
  const rendered = opts.quote === false ? value : quote(value);
  const existing = firstLine(block, tag);
  if (existing) {
    existing.raw = `${indentOf(existing.raw)}${tag} ${rendered}`;
    existing.value = rendered;
    return;
  }
  block.children.push(makeLine(`${indentForChildren(block)}${tag} ${rendered}`));
}

export function removeChildren(block: RppBlock, tag: string): void {
  block.children = block.children.filter((c) => c.tag !== tag);
}

/** Indentation that new children of this block should use. */
export function indentForChildren(block: RppBlock): string {
  for (const child of block.children) {
    const raw = child.type === 'block' ? child.header : child.raw;
    if (raw.trim() !== '') return indentOf(raw);
  }
  return `${indentOf(block.header)}  `;
}

/** Append a block whose body lines are given without indentation. */
export function appendBlock(parent: RppBlock, tag: string, headerAttrs: string, lines: string[]): RppBlock {
  const childIndent = indentForChildren(parent);
  const block: RppBlock = {
    type: 'block',
    header: `${childIndent}<${tag}${headerAttrs ? ` ${headerAttrs}` : ''}`,
    tag,
    children: lines.map((line) => makeLine(`${childIndent}  ${line}`)),
    close: `${childIndent}>`,
    after: [],
  };
  parent.children.push(block);
  return block;
}

/** Replace a block's children with new body lines, keeping its header. */
export function replaceBody(block: RppBlock, lines: string[]): void {
  const childIndent = `${indentOf(block.header)}  `;
  block.children = lines.map((line) => makeLine(`${childIndent}${line}`));
}
