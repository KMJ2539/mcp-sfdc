import { z } from "zod";
import type { Connection } from "jsforce";

const sObjectName = z.string().min(1).regex(/^[A-Za-z0-9_]+$/, "Invalid sObject API name");

export const createInputSchema = z.object({
  sobject: sObjectName.describe("sObject API name (e.g. Account, Contact, MyObj__c)"),
  fields: z.record(z.unknown()).describe("Field name → value map"),
  confirm: z.boolean().optional().default(false).describe("Must be true to actually execute. Default false = dry-run."),
});

export const updateInputSchema = z.object({
  sobject: sObjectName,
  id: z.string().min(15).max(18).describe("Record Id (15 or 18 chars)"),
  fields: z.record(z.unknown()).describe("Fields to update"),
  confirm: z.boolean().optional().default(false),
});

export const deleteInputSchema = z.object({
  sobject: sObjectName,
  ids: z.array(z.string().min(15).max(18)).min(1).max(200).describe("Record Ids to delete (max 200)"),
  confirm: z.boolean().optional().default(false),
});

export type CreateInput = z.infer<typeof createInputSchema>;
export type UpdateInput = z.infer<typeof updateInputSchema>;
export type DeleteInput = z.infer<typeof deleteInputSchema>;

export interface DmlResult {
  mode: "dry-run" | "execute";
  operation: "create" | "update" | "delete";
  sobject: string;
  preview: unknown;
  result?: unknown;
}

export async function runCreate(conn: Connection, input: CreateInput): Promise<DmlResult> {
  const preview = { sobject: input.sobject, fields: input.fields };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "create", sobject: input.sobject, preview };
  }
  const result = await conn.sobject(input.sobject).create(input.fields as Record<string, unknown>);
  return { mode: "execute", operation: "create", sobject: input.sobject, preview, result };
}

export async function runUpdate(conn: Connection, input: UpdateInput): Promise<DmlResult> {
  const payload = { Id: input.id, ...input.fields };
  const preview = { sobject: input.sobject, payload };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "update", sobject: input.sobject, preview };
  }
  const result = await conn.sobject(input.sobject).update(payload as { Id: string });
  return { mode: "execute", operation: "update", sobject: input.sobject, preview, result };
}

export async function runDelete(conn: Connection, input: DeleteInput): Promise<DmlResult> {
  const preview = { sobject: input.sobject, ids: input.ids, count: input.ids.length };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "delete", sobject: input.sobject, preview };
  }
  const result = await conn.sobject(input.sobject).destroy(input.ids);
  return { mode: "execute", operation: "delete", sobject: input.sobject, preview, result };
}
