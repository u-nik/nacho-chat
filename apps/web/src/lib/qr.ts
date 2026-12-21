import { encode } from "uqr";

// A QR code as the outline of its dark modules, one unit per module (docs/specification.md 5.12): the client draws it
// as one SVG path itself and inserts no markup.
export interface QrOutline {
  // Width and height in modules, the quiet zone included.
  size: number;
  // The dark modules, row by row, one rectangle per run.
  path: string;
}

// The quiet zone the standard asks for around the code, in modules.
const QUIET_ZONE = 4;

export function qrOutline(text: string): QrOutline {
  const { size, data } = encode(text, { ecc: "M", border: QUIET_ZONE });
  const runs: string[] = [];
  data.forEach((row, y) => {
    let start = -1;
    row.forEach((dark, x) => {
      if (dark && start < 0) {
        start = x;
      }
      if (start >= 0 && (!dark || x === row.length - 1)) {
        const end = dark ? x + 1 : x;
        runs.push(`M${start} ${y}h${end - start}v1h${start - end}z`);
        start = -1;
      }
    });
  });
  return { size, path: runs.join("") };
}
