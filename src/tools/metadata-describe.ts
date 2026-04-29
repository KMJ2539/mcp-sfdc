import { z } from "zod";
import type { Connection } from "jsforce";

const apiName = z.string().regex(/^[A-Za-z0-9_]+$/, "Invalid API name segment");

export const describeObjectInputSchema = z.object({
  sobject: apiName.describe("sObject API name (e.g. Account, MyObj__c)"),
  includeChildRelationships: z.boolean().optional().default(false),
});

export const describeGlobalInputSchema = z.object({
  customOnly: z.boolean().optional().default(false),
  namePattern: z.string().optional().describe("Substring (case-insensitive) to filter sObject API names"),
  limit: z.number().int().positive().max(2000).optional().default(500),
});

export const listFieldsInputSchema = z.object({
  sobject: apiName,
  namePattern: z.string().optional(),
});

export type DescribeObjectInput = z.infer<typeof describeObjectInputSchema>;
export type DescribeGlobalInput = z.infer<typeof describeGlobalInputSchema>;
export type ListFieldsInput = z.infer<typeof listFieldsInputSchema>;

interface SlimField {
  name: string;
  label: string;
  type: string;
  length?: number;
  precision?: number;
  scale?: number;
  nillable: boolean;
  custom: boolean;
  picklistValues?: Array<{ value: string; label: string; active: boolean }>;
  referenceTo?: string[];
  formula?: string;
}

function slimField(f: Record<string, unknown>): SlimField {
  const picklist = (f.picklistValues as Array<Record<string, unknown>> | undefined) ?? [];
  return {
    name: String(f.name),
    label: String(f.label ?? ""),
    type: String(f.type),
    length: typeof f.length === "number" && f.length > 0 ? f.length : undefined,
    precision: typeof f.precision === "number" && f.precision > 0 ? f.precision : undefined,
    scale: typeof f.scale === "number" ? f.scale : undefined,
    nillable: Boolean(f.nillable),
    custom: Boolean(f.custom),
    picklistValues: picklist.length
      ? picklist.map((p) => ({
          value: String(p.value),
          label: String(p.label ?? p.value),
          active: Boolean(p.active),
        }))
      : undefined,
    referenceTo: Array.isArray(f.referenceTo) && f.referenceTo.length
      ? (f.referenceTo as string[])
      : undefined,
    formula: typeof f.calculatedFormula === "string" ? f.calculatedFormula : undefined,
  };
}

export async function runDescribeObject(conn: Connection, input: DescribeObjectInput) {
  const meta = (await conn.sobject(input.sobject).describe()) as Record<string, unknown>;
  const fields = (meta.fields as Array<Record<string, unknown>>).map(slimField);
  const out: Record<string, unknown> = {
    name: meta.name,
    label: meta.label,
    labelPlural: meta.labelPlural,
    custom: meta.custom,
    keyPrefix: meta.keyPrefix,
    createable: meta.createable,
    updateable: meta.updateable,
    deletable: meta.deletable,
    queryable: meta.queryable,
    fieldCount: fields.length,
    fields,
  };
  if (input.includeChildRelationships) {
    const child = (meta.childRelationships as Array<Record<string, unknown>>) ?? [];
    out.childRelationships = child.map((c) => ({
      childSObject: c.childSObject,
      field: c.field,
      relationshipName: c.relationshipName,
      cascadeDelete: c.cascadeDelete,
    }));
  }
  return out;
}

export async function runDescribeGlobal(conn: Connection, input: DescribeGlobalInput) {
  const all = await conn.describeGlobal();
  let list = (all.sobjects as Array<Record<string, unknown>>).map((s) => ({
    name: String(s.name),
    label: String(s.label ?? ""),
    custom: Boolean(s.custom),
    queryable: Boolean(s.queryable),
    createable: Boolean(s.createable),
    keyPrefix: s.keyPrefix as string | undefined,
  }));
  if (input.customOnly) list = list.filter((s) => s.custom);
  if (input.namePattern) {
    const p = input.namePattern.toLowerCase();
    list = list.filter((s) => s.name.toLowerCase().includes(p));
  }
  const total = list.length;
  if (list.length > input.limit) list = list.slice(0, input.limit);
  return { total, returned: list.length, sobjects: list };
}

export async function runListFields(conn: Connection, input: ListFieldsInput) {
  const meta = (await conn.sobject(input.sobject).describe()) as Record<string, unknown>;
  let fields = (meta.fields as Array<Record<string, unknown>>).map(slimField);
  if (input.namePattern) {
    const p = input.namePattern.toLowerCase();
    fields = fields.filter((f) => f.name.toLowerCase().includes(p) || f.label.toLowerCase().includes(p));
  }
  return { sobject: input.sobject, count: fields.length, fields };
}
