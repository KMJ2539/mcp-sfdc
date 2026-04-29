import { z } from "zod";
import type { Connection } from "jsforce";
import { API_VERSION } from "../config.js";

const apiName = z.string().regex(/^[A-Za-z0-9_]+$/, "Invalid API name segment");

interface MetadataResult {
  mode: "dry-run" | "execute";
  operation: string;
  preview: unknown;
  result?: unknown;
}

async function flowExists(conn: Connection, fullName: string): Promise<boolean> {
  try {
    const r = await conn.metadata.read("Flow", fullName);
    const item = Array.isArray(r) ? r[0] : r;
    return Boolean(item && typeof item === "object" && (item as Record<string, unknown>).fullName);
  } catch {
    return false;
  }
}

export const upsertApexClassInputSchema = z.object({
  fullName: apiName.describe("Apex class name"),
  body: z.string().min(1).describe("Full class source including class declaration"),
  apiVersion: z.string().optional(),
  status: z.enum(["Active", "Deleted"]).optional().default("Active"),
  confirm: z.boolean().optional().default(false),
});
export type UpsertApexClassInput = z.infer<typeof upsertApexClassInputSchema>;

interface ToolingRecord { Id: string; }

async function findToolingId(conn: Connection, type: string, name: string): Promise<string | null> {
  const r = await conn.tooling.query(`SELECT Id FROM ${type} WHERE Name = '${name.replace(/'/g, "\\'")}' LIMIT 1`);
  const rec = (r.records as Array<ToolingRecord> | undefined)?.[0];
  return rec?.Id ?? null;
}

async function deployViaContainer(
  conn: Connection,
  contentEntityId: string,
  body: string,
  memberType: "ApexClassMember" | "ApexTriggerMember",
  pollIntervalMs = 1500,
  pollTimeoutMs = 60000,
): Promise<{ state: string; errorMsg?: string; deployDetails?: unknown }> {
  const containerName = `sfdcmcp_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  // 1. Create MetadataContainer
  const containerRes = (await conn.tooling.sobject("MetadataContainer").create({ Name: containerName })) as { id?: string; success?: boolean };
  const containerId = containerRes.id;
  if (!containerId) throw new Error("Failed to create MetadataContainer");

  try {
    // 2. Create *Member with new body
    await conn.tooling.sobject(memberType).create({
      MetadataContainerId: containerId,
      ContentEntityId: contentEntityId,
      Body: body,
    });

    // 3. Submit ContainerAsyncRequest
    const reqRes = (await conn.tooling.sobject("ContainerAsyncRequest").create({
      MetadataContainerId: containerId,
      IsCheckOnly: false,
    })) as { id?: string };
    const reqId = reqRes.id;
    if (!reqId) throw new Error("Failed to create ContainerAsyncRequest");

    // 4. Poll
    const start = Date.now();
    while (true) {
      const r = (await conn.tooling.sobject("ContainerAsyncRequest").retrieve(reqId)) as Record<string, unknown>;
      const state = String(r.State ?? "");
      if (state === "Completed") return { state, deployDetails: r.DeployDetails };
      if (state === "Failed" || state === "Error" || state === "Aborted" || state === "Invalidated") {
        const errMsg = (r.ErrorMsg as string) ?? "";
        const details = r.DeployDetails;
        return { state, errorMsg: errMsg, deployDetails: details };
      }
      if (Date.now() - start > pollTimeoutMs) {
        throw new Error(`ContainerAsyncRequest timed out after ${pollTimeoutMs}ms (state=${state})`);
      }
      await new Promise((res) => setTimeout(res, pollIntervalMs));
    }
  } finally {
    // 5. Cleanup container
    try { await conn.tooling.sobject("MetadataContainer").destroy(containerId); } catch { /* ignore */ }
  }
}

export async function runUpsertApexClass(conn: Connection, input: UpsertApexClassInput): Promise<MetadataResult> {
  const apiVersion = input.apiVersion ?? API_VERSION;
  const existingId = await findToolingId(conn, "ApexClass", input.fullName);
  const isUpdate = existingId !== null;
  const preview = {
    operation: isUpdate ? "update" : "create",
    fullName: input.fullName,
    apiVersion,
    status: input.status,
    bodyLength: input.body.length,
    via: isUpdate ? "Tooling MetadataContainer" : "Tooling ApexClass.create",
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.upsertApexClass", preview };
  }

  let result: unknown;
  if (isUpdate) {
    const r = await deployViaContainer(conn, existingId, input.body, "ApexClassMember");
    if (r.state !== "Completed") {
      throw new Error(`Apex deploy failed: state=${r.state}, ${r.errorMsg ?? JSON.stringify(r.deployDetails)}`);
    }
    result = { id: existingId, state: r.state, via: "MetadataContainer" };
  } else {
    result = await conn.tooling.sobject("ApexClass").create({ Body: input.body });
  }
  return { mode: "execute", operation: "metadata.upsertApexClass", preview, result };
}

export const upsertApexTriggerInputSchema = z.object({
  fullName: apiName.describe("Trigger name"),
  sobject: apiName.describe("sObject the trigger fires on"),
  body: z.string().min(1).describe("Full trigger source including trigger declaration"),
  apiVersion: z.string().optional(),
  status: z.enum(["Active", "Inactive", "Deleted"]).optional().default("Active"),
  confirm: z.boolean().optional().default(false),
});
export type UpsertApexTriggerInput = z.infer<typeof upsertApexTriggerInputSchema>;

export async function runUpsertApexTrigger(conn: Connection, input: UpsertApexTriggerInput): Promise<MetadataResult> {
  const apiVersion = input.apiVersion ?? API_VERSION;
  const existingId = await findToolingId(conn, "ApexTrigger", input.fullName);
  const isUpdate = existingId !== null;
  const preview = {
    operation: isUpdate ? "update" : "create",
    fullName: input.fullName,
    sobject: input.sobject,
    apiVersion,
    status: input.status,
    bodyLength: input.body.length,
    via: isUpdate ? "Tooling MetadataContainer" : "Tooling ApexTrigger.create",
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.upsertApexTrigger", preview };
  }

  let result: unknown;
  if (isUpdate) {
    const r = await deployViaContainer(conn, existingId, input.body, "ApexTriggerMember");
    if (r.state !== "Completed") {
      throw new Error(`Apex deploy failed: state=${r.state}, ${r.errorMsg ?? JSON.stringify(r.deployDetails)}`);
    }
    result = { id: existingId, state: r.state, via: "MetadataContainer" };
  } else {
    result = await conn.tooling.sobject("ApexTrigger").create({
      Body: input.body,
      TableEnumOrId: input.sobject,
    });
  }
  return { mode: "execute", operation: "metadata.upsertApexTrigger", preview, result };
}

export const upsertFlowInputSchema = z.object({
  fullName: z.string().min(1).describe("Flow API name (without -version suffix)"),
  definition: z.record(z.unknown()).describe("Flow Metadata object (matches Flow XML schema)"),
  confirm: z.boolean().optional().default(false),
});
export type UpsertFlowInput = z.infer<typeof upsertFlowInputSchema>;

export async function runUpsertFlow(conn: Connection, input: UpsertFlowInput): Promise<MetadataResult> {
  const isUpdate = await flowExists(conn, input.fullName);
  const meta = { fullName: input.fullName, ...input.definition };
  const preview = {
    operation: isUpdate ? "update (creates new active version)" : "create",
    fullName: input.fullName,
    definitionKeys: Object.keys(input.definition),
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.upsertFlow", preview };
  }
  const result = isUpdate
    ? await conn.metadata.update("Flow", meta as never)
    : await conn.metadata.create("Flow", meta as never);
  return { mode: "execute", operation: "metadata.upsertFlow", preview, result };
}
