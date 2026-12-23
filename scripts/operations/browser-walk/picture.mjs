const SCAN = 0xda;
const FRAME_HEADERS = new Set([0xc0, 0xc1]);
const HUFFMAN_TABLES = 0xc4;
const FIRST_BLOCK_BYTES = 4;

function* segments(jpeg) {
  let at = 2;
  while (at + 4 <= jpeg.length) {
    const kind = jpeg[at + 1];
    const length = jpeg.readUInt16BE(at + 2);
    yield { kind, body: jpeg.subarray(at + 4, at + 2 + length), end: at + 2 + length };
    if (kind === SCAN) return;
    at += 2 + length;
  }
}

function bitsOfZero(body, tables) {
  let at = 0;
  while (at < body.length) {
    const id = body[at];
    const counts = body.subarray(at + 1, at + 17);
    let index = at + 17;
    for (const [row, count] of counts.entries()) {
      for (let code = 0; code < count; code += 1, index += 1)
        if (body[index] === 0) tables.set(id, row + 1);
    }
    at = index;
  }
}

export function oneColour(base64) {
  const jpeg = Buffer.from(base64, "base64");
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("not a JPEG");
  const tables = new Map();
  let frame = null;
  for (const { kind, body, end } of segments(jpeg)) {
    if (kind === HUFFMAN_TABLES) bitsOfZero(body, tables);
    if (FRAME_HEADERS.has(kind)) {
      const parts = [];
      for (let part = 0; part < body[5]; part += 1)
        parts.push({ id: body[6 + part * 3], sampling: body[7 + part * 3] });
      frame = { height: body.readUInt16BE(1), width: body.readUInt16BE(3), parts };
    }
    if (kind !== SCAN || !frame) continue;
    const across = Math.max(...frame.parts.map(({ sampling }) => sampling >> 4));
    const down = Math.max(...frame.parts.map(({ sampling }) => sampling & 15));
    const units = Math.ceil(frame.width / (8 * across)) * Math.ceil(frame.height / (8 * down));
    let bits = 0;
    for (let part = 0; part < body[0]; part += 1) {
      const { sampling } = frame.parts.find(({ id }) => id === body[1 + part * 2]);
      const chosen = body[2 + part * 2];
      const blank = tables.get(chosen >> 4) + tables.get(0x10 | (chosen & 15));
      bits += units * (sampling >> 4) * (sampling & 15) * blank;
    }
    return jpeg.length - 2 - end <= bits / 8 + FIRST_BLOCK_BYTES * frame.parts.length;
  }
  throw new Error("a JPEG this check cannot read");
}
