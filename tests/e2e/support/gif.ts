/**
 * An animated GIF whose frames, each over the whole canvas, are red and green in turn, a fifth of a second each. It says
 * nothing about how often it repeats.
 */
export function animatedGif({ width = 16, height = 8, frames = 2 } = {}): Buffer {
  const word = (value: number) => [value & 0xff, value >> 8];
  const out = [...Buffer.from("GIF89a"), ...word(width), ...word(height), 0x80, 0, 0, 0xff, 0, 0, 0, 0xff, 0];
  for (let frame = 0; frame < frames; frame += 1) {
    out.push(0x21, 0xf9, 4, 0, ...word(20), 0, 0);
    out.push(0x2c, 0, 0, 0, 0, ...word(width), ...word(height), 0, 2);
    // Every pixel has a code of three bits, followed by one that starts the table of codes anew; 5 is the end.
    const bits = Array.from({ length: width * height }, () => [frame % 2, 4]).flat();
    const data: number[] = [];
    let held = 0;
    let count = 0;
    for (const code of [...bits, 5]) {
      held |= code << count;
      count += 3;
      while (count >= 8) {
        data.push(held & 0xff);
        held >>= 8;
        count -= 8;
      }
    }
    data.push(held);
    for (let at = 0; at < data.length; at += 255) {
      const block = data.slice(at, at + 255);
      out.push(block.length, ...block);
    }
    out.push(0);
  }
  return Buffer.from([...out, 0x3b]);
}
