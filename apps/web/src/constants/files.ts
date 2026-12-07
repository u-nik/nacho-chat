// A thumbnail appears in the history at most this large. The server delivers it up to twice that (docs/specification.md
// 3.11): sharp on double-density screens.
export const PREVIEW_BOX = { width: 360, height: 270 } as const;
