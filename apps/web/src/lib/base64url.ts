// Base64url without padding (RFC 4648, section 5), as the server and the browser's interfaces for keys use it.

// The bytes of a value; null for anything that is not base64url, the empty value included.
export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (value === "" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  let decoded: string;
  try {
    decoded = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
}

export function toBase64Url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
