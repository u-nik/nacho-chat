import type { Schema } from "./schema";

// Imports of Slack workspaces (docs/specification.md 3.34).
export type SpaceImport = Schema<"SpaceImport">;
export type SpaceImportStatus = Schema<"SpaceImportStatus">;
export type SpaceImportFailure = Schema<"SpaceImportFailure">;
export type SpaceImportContents = Schema<"SpaceImportContents">;
export type ImportChannel = Schema<"ImportChannel">;
export type ImportPerson = Schema<"ImportPerson">;
