// Eine zweite 401 kurz nach der Anmeldung heißt: Das Cookie kommt nicht an. Erneut weiterzuleiten wäre eine Schleife.
export const LOGIN_REDIRECT_COOLDOWN_MS = 15_000;

export function mayRedirectToLogin(lastRedirectAt: number | null, now: number): boolean {
  return lastRedirectAt === null || now - lastRedirectAt >= LOGIN_REDIRECT_COOLDOWN_MS;
}
