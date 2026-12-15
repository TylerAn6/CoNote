export type DrumPiece = 'kick' | 'snare' | 'hh_c' | 'hh_o' | 'hh_p' | 'ride' | 'crash' | 'tom' | 'other';
export type DrumMap = (pitch: number, ch?: number) => DrumPiece;

const gm: Record<number, DrumPiece> = {
  35: 'kick', 36: 'kick',
  38: 'snare', 40: 'snare',
  42: 'hh_c', 44: 'hh_p', 46: 'hh_o',
  49: 'crash', 57: 'crash',
  51: 'ride', 53: 'ride', 59: 'ride',
  41: 'tom', 43: 'tom', 45: 'tom', 47: 'tom', 48: 'tom', 50: 'tom',
};

export const gmDrumMap: DrumMap = (pitch) => gm[pitch] ?? 'other';

function pieceFor(name: string): DrumPiece {
  // Match words in kit labels like Kick_L, Rack Tom 2 and Hat - Open1.
  const s = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/\b[a-g][#b]?-?\d+\b/g, ' ') // A pitch label such as C1 is not a closed-hat marker.
    .replace(/[_\d]+/g, ' ')
    .replace(/\b(hh|hhat|hihat)(open|closed?|clsd|pedal|foot|tight)\b/g, '$1 $2');
  if (/\b(kick(?:drum)?|bass[ -]*drum|bd)\b/.test(s)) return 'kick';
  if (/\b(snare(?:drum)?|sd)\b/.test(s)) return 'snare';
  if (/\bcrash\b/.test(s)) return 'crash';
  if (/\bride\b/.test(s)) return 'ride';
  if (/\btoms?\b/.test(s)) return 'tom';
  if (/\bchh\b/.test(s)) return 'hh_c';
  if (/\bohh\b/.test(s)) return 'hh_o';
  if (/\bphh\b/.test(s)) return 'hh_p';
  if (/\b(hh|hhat|hihat|hats?)\b/.test(s)) {
    if (/\b(pedal|foot|chick|p)\b/.test(s)) return 'hh_p';
    if (/\b(open|o)\b/.test(s)) return 'hh_o';
    if (/\b(closed?|clsd|tight|c)\b/.test(s)) return 'hh_c';
  }
  return 'other';
}

/**
 * Read a single track's <MIDINOTENAMES> block or a REAPER note-name .txt file.
 * Channel numbers are zero-based. Omit ch to query only the omni (-1) map.
 * An explicit blank or unfamiliar label masks defaults to keep edits in scope.
 */
export function parseMidiNoteNames(text: string): DrumMap {
  // String.trim() also strips U+FEFF when a UTF-8 BOM precedes the first pitch.
  const lines = text.split('\n').map((line) => line.trim());
  const start = lines.findIndex((line) => /^<MIDINOTENAMES\b/i.test(line));
  const rpp = start >= 0;
  if (!rpp && lines.some((line) => line.startsWith('<'))) return gmDrumMap;

  const pieces = new Map<string, DrumPiece>();
  for (const line of lines.slice(start + 1)) {
    if (rpp && line === '>') break;
    // RPP: channel pitch name flags pitch. Text: pitch followed by the full label.
    const row = rpp
      ? /^(-?\d+)\s+(\d+)\s+("[^"]*"|'[^']*'|`[^`]*`|\S+)/.exec(line)
      : /^(\d+)(?:\s+(.+))?$/.exec(line);
    if (!row) continue;
    const ch = rpp ? Number(row[1]) : -1;
    const pitch = Number(row[rpp ? 2 : 1]);
    if (ch < -1 || ch > 15 || pitch > 127) continue; // CC names start at 128.
    pieces.set(`${ch}:${pitch}`, pieceFor(row[rpp ? 3 : 2] ?? ''));
  }

  return (pitch, ch = -1) =>
    pieces.get(`${ch}:${pitch}`) ?? pieces.get(`-1:${pitch}`) ?? gmDrumMap(pitch);
}
