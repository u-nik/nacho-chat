import * as z from "zod";

// Die CSP verbietet eval. Ohne `jitless` probiert zod es mit dem ersten Objekt-Schema aus; der Browser meldet schon den Versuch.
z.config({ jitless: true });

export * from "zod";
