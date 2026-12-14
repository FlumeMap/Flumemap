import { z } from "zod";

export const SCHEMA_VERSION = 1;

export const SchemaPlaceholder = z.object({
  version: z.literal(SCHEMA_VERSION),
});

export type SchemaPlaceholder = z.infer<typeof SchemaPlaceholder>;
