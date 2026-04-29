import { z } from "zod";
import type { Connection } from "jsforce";
import { API_VERSION } from "../config.js";

const apiName = z.string().regex(/^[A-Za-z0-9_]+$/, "Invalid API name segment");

const targetSchema = z.object({
  profiles: z.array(z.string()).optional(),
  permissionSets: z.array(z.string()).optional(),
  allProfiles: z.boolean().optional(),
}).refine(
  (t) => Boolean(t.allProfiles) || (t.profiles && t.profiles.length > 0) || (t.permissionSets && t.permissionSets.length > 0),
  "Must provide allProfiles=true, profiles, or permissionSets",
);

export const grantFieldFlsInputSchema = z.object({
  field: z.string().regex(/^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/, "Format: SObject.FieldApiName"),
  targets: targetSchema,
  permission: z.object({
    readable: z.boolean().default(true),
    editable: z.boolean().default(true),
  }),
  confirm: z.boolean().optional().default(false),
});

export const grantObjectPermsInputSchema = z.object({
  object: apiName,
  targets: targetSchema,
  permission: z.object({
    allowRead: z.boolean().default(true),
    allowCreate: z.boolean().default(true),
    allowEdit: z.boolean().default(true),
    viewAllRecords: z.boolean().optional().default(false),
    modifyAllRecords: z.boolean().optional().default(false),
  }),
  confirm: z.boolean().optional().default(false),
});

export const upsertPermissionSetInputSchema = z.object({
  fullName: apiName,
  label: z.string().min(1),
  description: z.string().optional(),
  fieldPermissions: z.array(z.object({
    field: z.string(),
    readable: z.boolean().default(true),
    editable: z.boolean().default(true),
  })).optional(),
  objectPermissions: z.array(z.object({
    object: z.string(),
    allowRead: z.boolean().default(true),
    allowCreate: z.boolean().default(true),
    allowEdit: z.boolean().default(true),
    viewAllRecords: z.boolean().optional().default(false),
    modifyAllRecords: z.boolean().optional().default(false),
  })).optional(),
  userPermissions: z.array(z.string()).optional().describe("List of user permission names to enable"),
  replace: z.boolean().optional().default(false).describe("If true, replace existing permission arrays instead of merging"),
  confirm: z.boolean().optional().default(false),
});

export type GrantFieldFlsInput = z.infer<typeof grantFieldFlsInputSchema>;
export type GrantObjectPermsInput = z.infer<typeof grantObjectPermsInputSchema>;
export type UpsertPermissionSetInput = z.infer<typeof upsertPermissionSetInputSchema>;

interface SaveLike {
  fullName?: string;
  success: boolean;
  errors?: Array<{ message?: string; statusCode?: string }> | { message?: string; statusCode?: string };
}

function flatten(r: SaveLike | SaveLike[] | undefined): SaveLike[] {
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

function chunked<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function listAllProfiles(conn: Connection): Promise<string[]> {
  const items = await conn.metadata.list([{ type: "Profile", folder: null as unknown as string }], API_VERSION);
  const arr = Array.isArray(items) ? items : items ? [items] : [];
  return arr
    .map((it) => (it as { fullName?: string }).fullName)
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

export interface GrantSummary {
  type: "Profile" | "PermissionSet";
  total: number;
  succeeded: number;
  failed: number;
  errors: Array<{ name: string; message: string }>;
}

interface MetadataResult {
  mode: "dry-run" | "execute";
  operation: string;
  preview: unknown;
  result?: unknown;
}

async function applyPermissions(
  conn: Connection,
  type: "Profile" | "PermissionSet",
  names: string[],
  patch: Record<string, unknown>,
): Promise<GrantSummary> {
  const summary: GrantSummary = { type, total: names.length, succeeded: 0, failed: 0, errors: [] };
  for (const chunk of chunked(names, 10)) {
    const payload = chunk.map((fullName) => ({ fullName, ...patch }));
    const r = (await conn.metadata.update(type, payload)) as SaveLike | SaveLike[];
    flatten(r).forEach((res, idx) => {
      if (res.success) summary.succeeded += 1;
      else {
        summary.failed += 1;
        const errs = Array.isArray(res.errors) ? res.errors : res.errors ? [res.errors] : [];
        const msg = errs.map((e) => `[${e.statusCode ?? "?"}] ${e.message ?? ""}`).join("; ") || "unknown error";
        summary.errors.push({ name: res.fullName ?? chunk[idx] ?? "(unknown)", message: msg });
      }
    });
  }
  return summary;
}

async function resolveTargets(
  conn: Connection,
  t: { profiles?: string[]; permissionSets?: string[]; allProfiles?: boolean },
): Promise<{ profiles: string[]; permissionSets: string[] }> {
  const profiles = t.allProfiles ? await listAllProfiles(conn) : t.profiles ?? [];
  const permissionSets = t.permissionSets ?? [];
  return { profiles, permissionSets };
}

export async function runGrantFieldFls(conn: Connection, input: GrantFieldFlsInput): Promise<MetadataResult> {
  const { profiles, permissionSets } = await resolveTargets(conn, input.targets);
  const fieldPerm = {
    field: input.field,
    readable: input.permission.readable,
    editable: input.permission.editable,
  };
  const preview = {
    field: input.field,
    permission: input.permission,
    targets: { profiles: profiles.length, permissionSets: permissionSets.length, profileNames: profiles, permissionSetNames: permissionSets },
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.grantFieldFls", preview };
  }
  const results: GrantSummary[] = [];
  if (profiles.length) results.push(await applyPermissions(conn, "Profile", profiles, { fieldPermissions: [fieldPerm] }));
  if (permissionSets.length) results.push(await applyPermissions(conn, "PermissionSet", permissionSets, { fieldPermissions: [fieldPerm] }));
  return { mode: "execute", operation: "metadata.grantFieldFls", preview, result: results };
}

export async function runGrantObjectPerms(conn: Connection, input: GrantObjectPermsInput): Promise<MetadataResult> {
  const { profiles, permissionSets } = await resolveTargets(conn, input.targets);
  const objPerm = { object: input.object, ...input.permission };
  const preview = {
    object: input.object,
    permission: input.permission,
    targets: { profiles: profiles.length, permissionSets: permissionSets.length, profileNames: profiles, permissionSetNames: permissionSets },
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.grantObjectPerms", preview };
  }
  const results: GrantSummary[] = [];
  if (profiles.length) results.push(await applyPermissions(conn, "Profile", profiles, { objectPermissions: [objPerm] }));
  if (permissionSets.length) results.push(await applyPermissions(conn, "PermissionSet", permissionSets, { objectPermissions: [objPerm] }));
  return { mode: "execute", operation: "metadata.grantObjectPerms", preview, result: results };
}

function mergeFieldPerms(
  existing: Array<Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const byField = new Map<string, Record<string, unknown>>();
  for (const e of existing) byField.set(String(e.field), e);
  for (const n of incoming) byField.set(String(n.field), n);
  return Array.from(byField.values());
}

function mergeObjectPerms(
  existing: Array<Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const byObj = new Map<string, Record<string, unknown>>();
  for (const e of existing) byObj.set(String(e.object), e);
  for (const n of incoming) byObj.set(String(n.object), n);
  return Array.from(byObj.values());
}

export async function runUpsertPermissionSet(conn: Connection, input: UpsertPermissionSetInput): Promise<MetadataResult> {
  let before: Record<string, unknown> | null = null;
  try {
    const r = await conn.metadata.read("PermissionSet", input.fullName);
    const item = Array.isArray(r) ? r[0] : r;
    if (item && Object.keys(item as object).length > 0) {
      before = item as Record<string, unknown>;
    }
  } catch {
    before = null;
  }

  const incomingFieldPerms = (input.fieldPermissions ?? []).map((fp) => ({
    field: fp.field,
    readable: fp.readable,
    editable: fp.editable,
  })) as Array<Record<string, unknown>>;
  const incomingObjectPerms = (input.objectPermissions ?? []).map((op) => ({
    object: op.object,
    allowRead: op.allowRead,
    allowCreate: op.allowCreate,
    allowEdit: op.allowEdit,
    viewAllRecords: op.viewAllRecords,
    modifyAllRecords: op.modifyAllRecords,
  })) as Array<Record<string, unknown>>;
  const incomingUserPerms = (input.userPermissions ?? []).map((name) => ({ name, enabled: true })) as Array<Record<string, unknown>>;

  const after: Record<string, unknown> = {
    fullName: input.fullName,
    label: input.label,
    hasActivationRequired: false,
  };
  if (input.description !== undefined) after.description = input.description;

  if (input.replace || !before) {
    if (incomingFieldPerms.length) after.fieldPermissions = incomingFieldPerms;
    if (incomingObjectPerms.length) after.objectPermissions = incomingObjectPerms;
    if (incomingUserPerms.length) after.userPermissions = incomingUserPerms;
  } else {
    const existingField = Array.isArray(before.fieldPermissions) ? (before.fieldPermissions as Array<Record<string, unknown>>) : before.fieldPermissions ? [before.fieldPermissions as Record<string, unknown>] : [];
    const existingObject = Array.isArray(before.objectPermissions) ? (before.objectPermissions as Array<Record<string, unknown>>) : before.objectPermissions ? [before.objectPermissions as Record<string, unknown>] : [];
    const existingUser = Array.isArray(before.userPermissions) ? (before.userPermissions as Array<Record<string, unknown>>) : before.userPermissions ? [before.userPermissions as Record<string, unknown>] : [];
    const mergedField = mergeFieldPerms(existingField, incomingFieldPerms);
    const mergedObject = mergeObjectPerms(existingObject, incomingObjectPerms);
    const userByName = new Map<string, Record<string, unknown>>();
    for (const u of existingUser) userByName.set(String(u.name), u);
    for (const u of incomingUserPerms) userByName.set(String(u.name), u);
    if (mergedField.length) after.fieldPermissions = mergedField;
    if (mergedObject.length) after.objectPermissions = mergedObject;
    if (userByName.size) after.userPermissions = Array.from(userByName.values());
  }

  const preview = {
    operation: before ? "update" : "create",
    fullName: input.fullName,
    fieldPermissionsCount: Array.isArray(after.fieldPermissions) ? (after.fieldPermissions as unknown[]).length : 0,
    objectPermissionsCount: Array.isArray(after.objectPermissions) ? (after.objectPermissions as unknown[]).length : 0,
    userPermissionsCount: Array.isArray(after.userPermissions) ? (after.userPermissions as unknown[]).length : 0,
    mergeStrategy: input.replace ? "replace" : "merge",
  };

  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.upsertPermissionSet", preview };
  }
  const result = before
    ? await conn.metadata.update("PermissionSet", after)
    : await conn.metadata.create("PermissionSet", after);
  return { mode: "execute", operation: "metadata.upsertPermissionSet", preview, result };
}
