import type { components } from "@/lib/api/schema";

// Typen für API-Daten kommen aus der API-Beschreibung und werden nicht nachgebaut.
export type Schema<Name extends keyof components["schemas"]> = components["schemas"][Name];
