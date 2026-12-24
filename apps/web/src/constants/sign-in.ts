// The rules of a new password, as the server checks them (apps/server/internal/auth/password.go, CheckPassword):
// at least so many characters, counted as code points, and at most so many bytes in UTF-8. What needs the server's list
// of common passwords, or the names it knows, only the server checks (PasswordErrorCode in src/lib/sign-in.ts).
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_BYTES = 1024;

// A link from an email carries its secret in the fragment: 32 random bytes in base64url without padding
// (apps/server/internal/secret, NewToken).
export const LINK_SECRET_LENGTH = 43;

// The paths of the server that are no page of the client (apps/server/internal/urls, notPages): a return address
// never leads there.
export const NOT_PAGES = ["/auth/", "/api/", "/ws/", "/hooks/", "/mcp/", "/.well-known/"] as const;

// The page of the link of a sign-in through a provider. A sign-in that leads there always asks the provider anew
// (apps/server/internal/auth/handlers.go, signsInAgain).
export const CONFIRM_IDENTITY_PATH = "/confirm-identity";
