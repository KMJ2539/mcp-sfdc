import { z } from "zod";
import type { Connection } from "jsforce";
import {
  grantFieldFlsToAllProfiles,
  grantObjectPermsToAllProfiles,
  type FlsGrantSummary,
} from "./metadata-fls.js";
import { buildDiff, mergeDefined } from "./_diff.js";

const apiName = z.string().regex(/^[A-Za-z0-9_]+$/, "Invalid API name segment");

export const createFieldInputSchema = z.object({
  sobject: apiName.describe("Parent sObject API name (e.g. Account, MyObj__c)"),
  fullName: apiName.describe("Field API name without object prefix. Must end with __c for custom field (e.g. Priority__c)"),
  label: z.string().min(1).describe("Field label shown in UI"),
  type: z.enum([
    "Text", "TextArea", "LongTextArea", "Number", "Currency", "Percent",
    "Date", "DateTime", "Email", "Phone", "Url", "Checkbox", "Picklist",
  ]).describe("Salesforce field type"),
  length: z.number().int().positive().optional().describe("Length for Text/TextArea (default 255 for Text)"),
  precision: z.number().int().positive().optional().describe("Total digits for Number/Currency/Percent"),
  scale: z.number().int().min(0).optional().describe("Decimal digits for Number/Currency/Percent"),
  required: z.boolean().optional().describe("Required field (only valid for some types)"),
  externalId: z.boolean().optional(),
  defaultValue: z.string().optional().describe("Default value formula (Apex-style literal)"),
  description: z.string().optional(),
  picklistValues: z.array(z.string()).optional().describe("For Picklist type: list of values"),
  visibleLines: z.number().int().positive().optional().describe("For LongTextArea"),
  formula: z.string().optional().describe("Formula expression. When set, the field becomes a formula field with `type` as the return type (Text, Number, Currency, Percent, Date, DateTime, Checkbox)."),
  formulaTreatBlanksAs: z.enum(["BlankAsZero", "BlankAsBlank"]).optional().describe("How blanks are treated in numeric formulas. Default BlankAsZero."),
  grantFls: z.boolean().optional().default(true).describe("After create, grant Read+Edit FLS to all Profiles. Formula fields auto-set to read-only. Default true."),
  confirm: z.boolean().optional().default(false),
});

export const createObjectInputSchema = z.object({
  fullName: apiName.refine((v) => v.endsWith("__c"), "Custom object API name must end with __c")
    .describe("Custom object API name (e.g. Project__c)"),
  label: z.string().min(1),
  pluralLabel: z.string().min(1),
  nameFieldLabel: z.string().optional().default("Name").describe("Label of the auto-Name field"),
  nameFieldType: z.enum(["Text", "AutoNumber"]).optional().default("Text"),
  autoNumberFormat: z.string().optional().describe('e.g. "PRJ-{0000}" when nameFieldType=AutoNumber'),
  sharingModel: z.enum(["Private", "Read", "ReadWrite", "ControlledByParent"]).optional().default("ReadWrite"),
  description: z.string().optional(),
  grantFls: z.boolean().optional().default(true).describe("After create, grant CRUD object permissions to all Profiles. Default true."),
  confirm: z.boolean().optional().default(false),
});

export const deleteFieldInputSchema = z.object({
  sobject: apiName,
  fullName: apiName.describe("Field API name without object prefix"),
  confirm: z.boolean().optional().default(false),
});

export const updateFieldInputSchema = z.object({
  sobject: apiName,
  fullName: apiName.describe("Field API name without object prefix"),
  label: z.string().min(1).optional(),
  length: z.number().int().positive().optional(),
  precision: z.number().int().positive().optional(),
  scale: z.number().int().min(0).optional(),
  required: z.boolean().optional(),
  externalId: z.boolean().optional(),
  defaultValue: z.string().optional(),
  description: z.string().optional(),
  visibleLines: z.number().int().positive().optional(),
  formula: z.string().optional(),
  formulaTreatBlanksAs: z.enum(["BlankAsZero", "BlankAsBlank"]).optional(),
  confirm: z.boolean().optional().default(false),
});

export const updateObjectInputSchema = z.object({
  fullName: apiName.describe("Object API name (custom must end with __c)"),
  label: z.string().min(1).optional(),
  pluralLabel: z.string().min(1).optional(),
  sharingModel: z.enum(["Private", "Read", "ReadWrite", "ControlledByParent"]).optional(),
  description: z.string().optional(),
  confirm: z.boolean().optional().default(false),
});

export const addPicklistValuesInputSchema = z.object({
  sobject: apiName,
  fullName: apiName.describe("Picklist field API name"),
  values: z.array(z.object({
    value: z.string().min(1),
    label: z.string().optional(),
    default: z.boolean().optional().default(false),
  })).min(1),
  confirm: z.boolean().optional().default(false),
});

export type CreateFieldInput = z.infer<typeof createFieldInputSchema>;
export type CreateObjectInput = z.infer<typeof createObjectInputSchema>;
export type DeleteFieldInput = z.infer<typeof deleteFieldInputSchema>;
export type UpdateFieldInput = z.infer<typeof updateFieldInputSchema>;
export type UpdateObjectInput = z.infer<typeof updateObjectInputSchema>;
export type AddPicklistValuesInput = z.infer<typeof addPicklistValuesInputSchema>;

interface MetadataResult {
  mode: "dry-run" | "execute";
  operation: string;
  preview: unknown;
  result?: unknown;
  fls?: FlsGrantSummary | { skipped: true; reason: string };
}

function buildFieldMetadata(input: CreateFieldInput): Record<string, unknown> {
  const m: Record<string, unknown> = {
    fullName: `${input.sobject}.${input.fullName}`,
    label: input.label,
    type: input.type,
  };
  if (input.description) m.description = input.description;
  if (input.externalId !== undefined) m.externalId = input.externalId;

  if (input.formula) {
    // Formula field — `required`/`defaultValue` are not valid; SF rejects them.
    m.formula = input.formula;
    if (input.formulaTreatBlanksAs) m.formulaTreatBlanksAs = input.formulaTreatBlanksAs;
    // Numeric formulas need precision/scale; Text formulas don't.
    if (input.type === "Number" || input.type === "Currency" || input.type === "Percent") {
      m.precision = input.precision ?? 18;
      m.scale = input.scale ?? 2;
    }
    return m;
  }

  if (input.required !== undefined) m.required = input.required;
  if (input.defaultValue) m.defaultValue = input.defaultValue;

  switch (input.type) {
    case "Text":
      m.length = input.length ?? 255;
      break;
    case "TextArea":
      // TextArea has no length attribute (fixed 255).
      break;
    case "LongTextArea":
      m.length = input.length ?? 32768;
      m.visibleLines = input.visibleLines ?? 3;
      break;
    case "Number":
    case "Currency":
    case "Percent":
      m.precision = input.precision ?? 18;
      m.scale = input.scale ?? 0;
      break;
    case "Picklist":
      if (!input.picklistValues || input.picklistValues.length === 0) {
        throw new Error("Picklist type requires picklistValues");
      }
      m.valueSet = {
        valueSetDefinition: {
          sorted: false,
          value: input.picklistValues.map((v) => ({ fullName: v, default: false, label: v })),
        },
      };
      break;
    default:
      // Date, DateTime, Email, Phone, Url, Checkbox — no extra attrs needed
      break;
  }
  return m;
}

function buildObjectMetadata(input: CreateObjectInput): Record<string, unknown> {
  const nameField: Record<string, unknown> = {
    label: input.nameFieldLabel,
    type: input.nameFieldType,
  };
  if (input.nameFieldType === "AutoNumber" && input.autoNumberFormat) {
    nameField.displayFormat = input.autoNumberFormat;
  }
  return {
    fullName: input.fullName,
    label: input.label,
    pluralLabel: input.pluralLabel,
    nameField,
    deploymentStatus: "Deployed",
    sharingModel: input.sharingModel,
    description: input.description,
  };
}

export async function runCreateField(conn: Connection, input: CreateFieldInput): Promise<MetadataResult> {
  const meta = buildFieldMetadata(input);
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.createField", preview: meta };
  }
  const result = await conn.metadata.create("CustomField", meta);
  const out: MetadataResult = { mode: "execute", operation: "metadata.createField", preview: meta, result };

  const grantFls = input.grantFls ?? true;
  const created = Array.isArray(result) ? result[0] : result;
  if (grantFls && created?.success) {
    const isFormula = Boolean(input.formula);
    out.fls = await grantFieldFlsToAllProfiles(conn, `${input.sobject}.${input.fullName}`, !isFormula);
  } else if (!grantFls) {
    out.fls = { skipped: true, reason: "grantFls=false" };
  } else if (created && !created.success) {
    out.fls = { skipped: true, reason: "create failed" };
  }
  return out;
}

export async function runCreateObject(conn: Connection, input: CreateObjectInput): Promise<MetadataResult> {
  const meta = buildObjectMetadata(input);
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.createObject", preview: meta };
  }
  const result = await conn.metadata.create("CustomObject", meta);
  const out: MetadataResult = { mode: "execute", operation: "metadata.createObject", preview: meta, result };

  const grantFls = input.grantFls ?? true;
  const created = Array.isArray(result) ? result[0] : result;
  if (grantFls && created?.success) {
    out.fls = await grantObjectPermsToAllProfiles(conn, input.fullName);
  } else if (!grantFls) {
    out.fls = { skipped: true, reason: "grantFls=false" };
  } else if (created && !created.success) {
    out.fls = { skipped: true, reason: "create failed" };
  }
  return out;
}

async function readMeta(conn: Connection, type: string, fullName: string): Promise<Record<string, unknown>> {
  const r = await conn.metadata.read(type as never, fullName);
  const item = Array.isArray(r) ? r[0] : r;
  if (!item || (typeof item === "object" && Object.keys(item as object).length === 0)) {
    throw new Error(`${type} not found: ${fullName}`);
  }
  return item as Record<string, unknown>;
}

export async function runUpdateField(conn: Connection, input: UpdateFieldInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  const before = await readMeta(conn, "CustomField", fullName);

  const patch: Record<string, unknown> = {};
  if (input.label !== undefined) patch.label = input.label;
  if (input.length !== undefined) patch.length = input.length;
  if (input.precision !== undefined) patch.precision = input.precision;
  if (input.scale !== undefined) patch.scale = input.scale;
  if (input.required !== undefined) patch.required = input.required;
  if (input.externalId !== undefined) patch.externalId = input.externalId;
  if (input.defaultValue !== undefined) patch.defaultValue = input.defaultValue;
  if (input.description !== undefined) patch.description = input.description;
  if (input.visibleLines !== undefined) patch.visibleLines = input.visibleLines;
  if (input.formula !== undefined) patch.formula = input.formula;
  if (input.formulaTreatBlanksAs !== undefined) patch.formulaTreatBlanksAs = input.formulaTreatBlanksAs;

  const after = mergeDefined(before, patch);
  after.fullName = fullName;
  const diff = buildDiff(before, after);

  const warnings: string[] = [];
  if (typeof before.length === "number" && typeof after.length === "number" && after.length < before.length) {
    warnings.push(`length shrinking ${before.length} -> ${after.length} may truncate data`);
  }
  if (warnings.length) diff.warnings = warnings;

  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.updateField", preview: diff };
  }
  const result = await conn.metadata.update("CustomField", after);
  return { mode: "execute", operation: "metadata.updateField", preview: diff, result };
}

export async function runUpdateObject(conn: Connection, input: UpdateObjectInput): Promise<MetadataResult> {
  const before = await readMeta(conn, "CustomObject", input.fullName);

  const patch: Record<string, unknown> = {};
  if (input.label !== undefined) patch.label = input.label;
  if (input.pluralLabel !== undefined) patch.pluralLabel = input.pluralLabel;
  if (input.sharingModel !== undefined) patch.sharingModel = input.sharingModel;
  if (input.description !== undefined) patch.description = input.description;

  const after = mergeDefined(before, patch);
  after.fullName = input.fullName;
  const diff = buildDiff(before, after);

  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.updateObject", preview: diff };
  }
  const result = await conn.metadata.update("CustomObject", after);
  return { mode: "execute", operation: "metadata.updateObject", preview: diff, result };
}

export async function runAddPicklistValues(conn: Connection, input: AddPicklistValuesInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  const before = await readMeta(conn, "CustomField", fullName);

  if (before.type !== "Picklist" && before.type !== "MultiselectPicklist") {
    throw new Error(`Field is not a picklist (type=${before.type})`);
  }

  const valueSet = (before.valueSet as Record<string, unknown> | undefined) ?? {};
  const def = (valueSet.valueSetDefinition as Record<string, unknown> | undefined) ?? { sorted: false, value: [] };
  const existing = (def.value as Array<Record<string, unknown>> | undefined) ?? [];
  const existingNames = new Set(existing.map((v) => String(v.fullName)));

  const toAdd: Array<Record<string, unknown>> = [];
  const skipped: string[] = [];
  for (const v of input.values) {
    if (existingNames.has(v.value)) {
      skipped.push(v.value);
      continue;
    }
    toAdd.push({ fullName: v.value, label: v.label ?? v.value, default: v.default ?? false });
  }

  const merged = [...existing, ...toAdd];
  const after = {
    ...before,
    fullName,
    valueSet: {
      ...valueSet,
      valueSetDefinition: { sorted: Boolean(def.sorted), value: merged },
    },
  };

  const preview = {
    field: fullName,
    added: toAdd.map((v) => v.fullName),
    skippedExisting: skipped,
    totalAfter: merged.length,
  };

  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.addPicklistValues", preview };
  }
  if (toAdd.length === 0) {
    return { mode: "execute", operation: "metadata.addPicklistValues", preview, result: { skipped: true, reason: "all values already present" } };
  }
  const result = await conn.metadata.update("CustomField", after);
  return { mode: "execute", operation: "metadata.addPicklistValues", preview, result };
}

export async function runDeleteField(conn: Connection, input: DeleteFieldInput): Promise<MetadataResult> {
  const fullName = `${input.sobject}.${input.fullName}`;
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.deleteField", preview: { fullName } };
  }
  const result = await conn.metadata.delete("CustomField", fullName);
  return { mode: "execute", operation: "metadata.deleteField", preview: { fullName }, result };
}
