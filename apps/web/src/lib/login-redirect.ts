// A second 401 shortly after sign-in means: the cookie does not arrive. Redirecting again would be a loop.
export const LOGIN_REDIRECT_COOLDOWN_MS = 15_000;

export function mayRedirectToLogin(lastRedirectAt: number | null, now: number): boolean {
  return lastRedirectAt === null || now - lastRedirectAt >= LOGIN_REDIRECT_COOLDOWN_MS;
}
