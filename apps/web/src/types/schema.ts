import type { components } from "@/lib/api/schema";

// Types for API data come from the API description and are not rebuilt by hand.
export type Schema<Name extends keyof components["schemas"]> = components["schemas"][Name];
