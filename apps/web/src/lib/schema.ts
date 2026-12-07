import * as z from "zod";

// The CSP forbids eval. Without `jitless`, zod tries it with the first object schema; the browser already reports the
// attempt.
z.config({ jitless: true });

export * from "zod";
