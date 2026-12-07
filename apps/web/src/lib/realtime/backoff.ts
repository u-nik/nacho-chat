const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

// Grows with each failed attempt and spreads by half, so that not everyone comes back at once after a rollout; random
// in [0, 1).
export function reconnectDelay(attempt: number, random: number): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempt, 10));
  return Math.round(ceiling * (0.5 + random / 2));
}
