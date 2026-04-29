import { z } from "zod";
import type { Connection } from "jsforce";

const apiName = z.string().regex(/^[A-Za-z0-9_]+$/, "Invalid API name segment");

interface MetadataResult {
  mode: "dry-run" | "execute";
  operation: string;
  preview: unknown;
  result?: unknown;
}

async function exists(conn: Connection, type: string, fullName: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await conn.metadata.read(type as never, fullName);
    const item = Array.isArray(r) ? r[0] : r;
    if (item && typeof item === "object" && Object.keys(item as object).length > 0 && (item as Record<string, unknown>).fullName) {
      return item as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

async function upsert(
  conn: Connection,
  type: string,
  fullName: string,
  meta: Record<string, unknown>,
  confirm: boolean,
  operation: string,
): Promise<MetadataResult> {
  const before = await exists(conn, type, fullName);
  const op = before ? "update" : "create";
  const preview = { operation: op, type, fullName, meta };
  if (!confirm) {
    return { mode: "dry-run", operation, preview };
  }
  const result = before
    ? await conn.metadata.update(type as never, meta as never)
    : await conn.metadata.create(type as never, meta as never);
  return { mode: "execute", operation, preview, result };
}

// ValidationRule
export const upsertValidationRuleInputSchema = z.object({
  sobject: apiName,
  fullName: apiName.describe("Rule API name (without object prefix)"),
  errorConditionFormula: z.string().min(1),
  errorMessage: z.string().min(1),
  errorDisplayField: z.string().optional(),
  active: z.boolean().optional().default(true),
  description: z.string().optional(),
  confirm: z.boolean().optional().default(false),
});
export type UpsertValidationRuleInput = z.infer<typeof upsertValidationRuleInputSchema>;

export async function runUpsertValidationRule(conn: Connection, input: UpsertValidationRuleInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  const meta: Record<string, unknown> = {
    fullName,
    active: input.active,
    errorConditionFormula: input.errorConditionFormula,
    errorMessage: input.errorMessage,
  };
  if (input.errorDisplayField) meta.errorDisplayField = input.errorDisplayField;
  if (input.description) meta.description = input.description;
  return upsert(conn, "ValidationRule", fullName, meta, input.confirm, "metadata.upsertValidationRule");
}

// RecordType
export const upsertRecordTypeInputSchema = z.object({
  sobject: apiName,
  fullName: apiName,
  label: z.string().min(1),
  active: z.boolean().optional().default(true),
  description: z.string().optional(),
  businessProcess: z.string().optional(),
  confirm: z.boolean().optional().default(false),
});
export type UpsertRecordTypeInput = z.infer<typeof upsertRecordTypeInputSchema>;

export async function runUpsertRecordType(conn: Connection, input: UpsertRecordTypeInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  const meta: Record<string, unknown> = {
    fullName,
    label: input.label,
    active: input.active,
  };
  if (input.description) meta.description = input.description;
  if (input.businessProcess) meta.businessProcess = input.businessProcess;
  return upsert(conn, "RecordType", fullName, meta, input.confirm, "metadata.upsertRecordType");
}

// LayoutAssignment (modifies Profile)
export const upsertLayoutAssignmentInputSchema = z.object({
  profile: z.string().min(1),
  layout: z.string().min(1).describe("Layout fullName, e.g. Account-Account Layout"),
  recordType: z.string().optional().describe("e.g. Account.Customer"),
  confirm: z.boolean().optional().default(false),
});
export type UpsertLayoutAssignmentInput = z.infer<typeof upsertLayoutAssignmentInputSchema>;

export async function runUpsertLayoutAssignment(conn: Connection, input: UpsertLayoutAssignmentInput): Promise<MetadataResult> {
  const before = await exists(conn, "Profile", input.profile);
  if (!before) throw new Error(`Profile not found: ${input.profile}`);

  const existing = Array.isArray(before.layoutAssignments)
    ? (before.layoutAssignments as Array<Record<string, unknown>>)
    : before.layoutAssignments ? [before.layoutAssignments as Record<string, unknown>] : [];

  const filtered = existing.filter((a) => !(a.layout === input.layout && (a.recordType ?? null) === (input.recordType ?? null)));
  const newAssignment: Record<string, unknown> = { layout: input.layout };
  if (input.recordType) newAssignment.recordType = input.recordType;
  const merged = [...filtered, newAssignment];

  const after = { fullName: input.profile, layoutAssignments: merged };
  const preview = {
    profile: input.profile,
    layout: input.layout,
    recordType: input.recordType ?? null,
    totalAssignments: merged.length,
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.upsertLayoutAssignment", preview };
  }
  const result = await conn.metadata.update("Profile", after);
  return { mode: "execute", operation: "metadata.upsertLayoutAssignment", preview, result };
}

// ListView
export const upsertListViewInputSchema = z.object({
  sobject: apiName,
  fullName: apiName,
  label: z.string().min(1),
  filterScope: z.enum(["Everything", "Mine", "Queue", "Delegated", "MyTerritory", "MyTeamTerritory", "Team"]).default("Everything"),
  columns: z.array(z.string()).min(1),
  filters: z.array(z.object({
    field: z.string(),
    operation: z.enum(["equals", "notEqual", "lessThan", "greaterThan", "lessOrEqual", "greaterOrEqual", "contains", "notContain", "startsWith", "includes", "excludes", "within"]),
    value: z.string().optional(),
  })).optional(),
  confirm: z.boolean().optional().default(false),
});
export type UpsertListViewInput = z.infer<typeof upsertListViewInputSchema>;

export async function runUpsertListView(conn: Connection, input: UpsertListViewInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  const meta: Record<string, unknown> = {
    fullName,
    label: input.label,
    filterScope: input.filterScope,
    columns: input.columns,
  };
  if (input.filters && input.filters.length) {
    meta.filters = input.filters.map((f) => ({
      field: f.field,
      operation: f.operation,
      value: f.value,
    }));
  }
  return upsert(conn, "ListView", fullName, meta, input.confirm, "metadata.upsertListView");
}

// CustomLabel
export const upsertCustomLabelInputSchema = z.object({
  fullName: apiName,
  value: z.string().min(1),
  language: z.string().optional().default("en_US"),
  categories: z.string().optional(),
  shortDescription: z.string().optional(),
  protected: z.boolean().optional().default(false),
  confirm: z.boolean().optional().default(false),
});
export type UpsertCustomLabelInput = z.infer<typeof upsertCustomLabelInputSchema>;

export async function runUpsertCustomLabel(conn: Connection, input: UpsertCustomLabelInput): Promise<MetadataResult> {
  const meta: Record<string, unknown> = {
    fullName: input.fullName,
    value: input.value,
    language: input.language,
    protected: input.protected,
    shortDescription: input.shortDescription ?? input.fullName,
  };
  if (input.categories) meta.categories = input.categories;
  return upsert(conn, "CustomLabel", input.fullName, meta, input.confirm, "metadata.upsertCustomLabel");
}
