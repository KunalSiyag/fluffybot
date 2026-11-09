const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PAD = 61;
const INVALID = 255;
const CHUNK_BYTES = 6_144;

const ENCODE = new Uint8Array(64);
const DECODE = new Uint8Array(256).fill(INVALID);
for (let index = 0; index < 64; index += 1) {
  const code = ALPHABET.charCodeAt(index);
  ENCODE[index] = code;
  DECODE[code] = index;
}

function encodeChunk(bytes: Uint8Array, start: number, end: number): string {
  const codes = new Array<number>(Math.ceil((end - start) / 3) * 4);
  let out = 0;
  let index = start;
  for (; index + 2 < end; index += 3) {
    const triple = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!;
    codes[out++] = ENCODE[triple >>> 18]!;
    codes[out++] = ENCODE[(triple >>> 12) & 63]!;
    codes[out++] = ENCODE[(triple >>> 6) & 63]!;
    codes[out++] = ENCODE[triple & 63]!;
  }
  const rest = end - index;
  if (rest === 1) {
    const value = bytes[index]!;
    codes[out++] = ENCODE[value >>> 2]!;
    codes[out++] = ENCODE[(value & 3) << 4]!;
    codes[out++] = PAD;
    codes[out++] = PAD;
  } else if (rest === 2) {
    const value = (bytes[index]! << 8) | bytes[index + 1]!;
    codes[out++] = ENCODE[value >>> 10]!;
    codes[out++] = ENCODE[(value >>> 4) & 63]!;
    codes[out++] = ENCODE[(value & 15) << 2]!;
    codes[out++] = PAD;
  }
  return String.fromCharCode.apply(null, codes);
}

export function encodeBase64(bytes: Uint8Array): string {
  if (bytes.length <= CHUNK_BYTES) return encodeChunk(bytes, 0, bytes.length);
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
    parts.push(encodeChunk(bytes, start, Math.min(start + CHUNK_BYTES, bytes.length)));
  }
  return parts.join("");
}

export function decodeBase64(text: string): Uint8Array {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === PAD) end -= 1;
  if (end % 4 === 1) throw new Error("Invalid base64 length");
  const bytes = new Uint8Array(Math.floor((end * 3) / 4));
  let out = 0;
  let index = 0;
  for (; index + 3 < end; index += 4) {
    const a = DECODE[text.charCodeAt(index)]!;
    const b = DECODE[text.charCodeAt(index + 1)]!;
    const c = DECODE[text.charCodeAt(index + 2)]!;
    const d = DECODE[text.charCodeAt(index + 3)]!;
    if ((a | b | c | d) > 63) throw new Error("Invalid base64 character");
    const quad = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[out++] = quad >>> 16;
    bytes[out++] = (quad >>> 8) & 255;
    bytes[out++] = quad & 255;
  }
  const rest = end - index;
  if (rest >= 2) {
    const a = DECODE[text.charCodeAt(index)]!;
    const b = DECODE[text.charCodeAt(index + 1)]!;
    const c = rest === 3 ? DECODE[text.charCodeAt(index + 2)]! : 0;
    if ((a | b | c) > 63) throw new Error("Invalid base64 character");
    bytes[out++] = (a << 2) | (b >>> 4);
    if (rest === 3) bytes[out++] = ((b & 15) << 4) | (c >>> 2);
  }
  return bytes;
}
