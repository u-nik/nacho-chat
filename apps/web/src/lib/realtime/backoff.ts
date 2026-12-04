const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

// Wächst je Fehlversuch und streut um die Hälfte, damit nach einem Rollout nicht alle zugleich kommen; random in [0, 1).
export function reconnectDelay(attempt: number, random: number): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempt, 10));
  return Math.round(ceiling * (0.5 + random / 2));
}
