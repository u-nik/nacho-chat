// The widget of ALTCHA, the captcha of the registration (docs/specification.md 5.3, 5.12). Only the registration's
// captcha imports this, with import(): its build without styles of its own, whose stylesheet comes as a file, so that it
// inserts no <style> the content security policy would refuse, and the worker for the key derivation api asks for,
// which Vite builds into a file of its own under assets/.
import type {} from "altcha/types/global";
import "altcha/external";
import "altcha/i18n/de";
import "altcha/i18n/fr-fr";
import "altcha/altcha.css";
import Pbkdf2Worker from "altcha/workers/pbkdf2?worker";

// The widget registers itself under $altcha when it loads; the algorithm of api's challenges needs its worker.
globalThis.$altcha.algorithms.set("PBKDF2/SHA-256", () => new Pbkdf2Worker());

// The path of api that issues a challenge (apps/server/internal/api/sign_in.go).
export const CHALLENGE_PATH = "/auth/captcha";
