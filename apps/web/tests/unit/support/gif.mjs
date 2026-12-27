// A GIF of so many frames on a canvas of this size; every frame is one black pixel. Behind each comes a comment.
export function gif({ width = 8, height = 8, frames = 2, bytes = 0 } = {}) {
  const word = (value) => [value & 0xff, value >> 8];
  // The canvas with a palette of two colours, both black.
  const out = [...Buffer.from("GIF89a"), ...word(width), ...word(height), 0x80, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let index = 0; index < frames; index += 1) {
    out.push(0x21, 0xf9, 4, 0, 10, 0, 0, 0);
    out.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0);
    // The bytes of a comment are no blocks, whatever they are.
    out.push(0x21, 0xfe, 3, 0x2c, 0x2c, 0x2c, 0);
  }
  out.push(0x3b);
  const data = new Uint8Array(Math.max(out.length, bytes));
  data.set(out);
  return data;
}
