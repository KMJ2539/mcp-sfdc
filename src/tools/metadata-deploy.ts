import { z } from "zod";
import type { Connection } from "jsforce";
import JSZip from "jszip";
import { API_VERSION } from "../config.js";

interface MetadataResult {
  mode: "dry-run" | "execute";
  operation: string;
  preview: unknown;
  result?: unknown;
}

const componentSchema = z.object({
  type: z.string().min(1).describe("Metadata type, e.g. CustomObject, ApexClass"),
  fullName: z.string().min(1),
  xml: z.string().optional().describe("Pre-built metadata XML body (without <?xml?> header)"),
  metadata: z.record(z.unknown()).optional().describe("Metadata as JS object — converted to XML if xml not provided"),
}).refine((c) => c.xml || c.metadata, "Provide either xml or metadata");

const deployOptionsSchema = z.object({
  checkOnly: z.boolean().optional().default(false),
  runTests: z.array(z.string()).optional(),
  testLevel: z.enum(["NoTestRun", "RunSpecifiedTests", "RunLocalTests", "RunAllTestsInOrg"]).optional(),
  rollbackOnError: z.boolean().optional().default(true),
  ignoreWarnings: z.boolean().optional().default(false),
  pollIntervalMs: z.number().int().min(500).max(10000).optional().default(2000),
  pollTimeoutMs: z.number().int().min(10000).max(600000).optional().default(180000),
});

export const deployInputSchema = z.object({
  components: z.array(componentSchema).min(1).max(200),
  options: deployOptionsSchema.optional().default({}),
  apiVersion: z.string().optional(),
  confirm: z.boolean().optional().default(false),
});

export const validateDeployInputSchema = z.object({
  components: z.array(componentSchema).min(1).max(200),
  runTests: z.array(z.string()).optional(),
  testLevel: z.enum(["NoTestRun", "RunSpecifiedTests", "RunLocalTests", "RunAllTestsInOrg"]).optional(),
  apiVersion: z.string().optional(),
  pollIntervalMs: z.number().int().min(500).max(10000).optional().default(2000),
  pollTimeoutMs: z.number().int().min(10000).max(600000).optional().default(180000),
  confirm: z.boolean().optional().default(false),
});

export const retrieveInputSchema = z.object({
  types: z.array(z.object({
    name: z.string().min(1),
    members: z.array(z.string().min(1)).min(1).max(50),
  })).min(1).max(20),
  apiVersion: z.string().optional(),
});

export type DeployInput = z.infer<typeof deployInputSchema>;
export type ValidateDeployInput = z.infer<typeof validateDeployInputSchema>;
export type RetrieveInput = z.infer<typeof retrieveInputSchema>;

interface ComponentInput {
  type: string;
  fullName: string;
  xml?: string;
  metadata?: Record<string, unknown>;
}

const TYPE_FOLDER: Record<string, { folder: string; suffix: string; nested?: boolean }> = {
  ApexClass: { folder: "classes", suffix: "cls" },
  ApexTrigger: { folder: "triggers", suffix: "trigger" },
  CustomObject: { folder: "objects", suffix: "object" },
  CustomField: { folder: "objects", suffix: "object", nested: true },
  ValidationRule: { folder: "objects", suffix: "object", nested: true },
  RecordType: { folder: "objects", suffix: "object", nested: true },
  ListView: { folder: "objects", suffix: "object", nested: true },
  Flow: { folder: "flows", suffix: "flow" },
  PermissionSet: { folder: "permissionsets", suffix: "permissionset" },
  Profile: { folder: "profiles", suffix: "profile" },
  Layout: { folder: "layouts", suffix: "layout" },
  CustomLabels: { folder: "labels", suffix: "labels" },
};

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function objToXml(obj: unknown, indent = 2): string {
  if (obj === null || obj === undefined) return "";
  if (typeof obj === "string") return escapeXml(obj);
  if (typeof obj === "number" || typeof obj === "boolean") return String(obj);
  if (Array.isArray(obj)) {
    return obj.map((v) => objToXml(v, indent)).join("");
  }
  if (typeof obj === "object") {
    const pad = " ".repeat(indent);
    let out = "";
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (typeof item === "object" && item !== null) {
            out += `${pad}<${k}>\n${objToXml(item, indent + 2)}${pad}</${k}>\n`;
          } else {
            out += `${pad}<${k}>${objToXml(item, indent)}</${k}>\n`;
          }
        }
      } else if (typeof v === "object" && v !== null) {
        out += `${pad}<${k}>\n${objToXml(v, indent + 2)}${pad}</${k}>\n`;
      } else {
        out += `${pad}<${k}>${objToXml(v, indent)}</${k}>\n`;
      }
    }
    return out;
  }
  return "";
}

function buildXmlDoc(rootTag: string, obj: Record<string, unknown>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${rootTag} xmlns="http://soap.sforce.com/2006/04/metadata">\n${objToXml(obj, 2)}</${rootTag}>\n`;
}

function buildPackageXml(types: Map<string, Set<string>>, apiVersion: string): string {
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n';
  for (const [name, members] of types) {
    xml += "  <types>\n";
    for (const m of members) xml += `    <members>${escapeXml(m)}</members>\n`;
    xml += `    <name>${name}</name>\n  </types>\n`;
  }
  xml += `  <version>${apiVersion}</version>\n</Package>\n`;
  return xml;
}

async function buildZip(components: ComponentInput[], apiVersion: string): Promise<Buffer> {
  const zip = new JSZip();
  const pkgTypes = new Map<string, Set<string>>();

  // Group nested components (CustomField/ValidationRule/etc) by parent CustomObject
  const nestedByObject = new Map<string, Array<{ type: string; fullName: string; body: string }>>();

  for (const c of components) {
    const td = TYPE_FOLDER[c.type];
    if (!td) throw new Error(`Unsupported metadata type for deploy: ${c.type}`);
    const body = c.xml ?? objToXml(c.metadata ?? {}, 2);

    if (td.nested) {
      // nested under CustomObject — fullName is "Object.Member"
      const [obj, member] = c.fullName.split(".");
      if (!obj || !member) throw new Error(`Nested component fullName must be Object.Member: ${c.fullName}`);
      const arr = nestedByObject.get(obj) ?? [];
      arr.push({ type: c.type, fullName: member, body });
      nestedByObject.set(obj, arr);
      const set = pkgTypes.get(c.type) ?? new Set<string>();
      set.add(c.fullName);
      pkgTypes.set(c.type, set);
    } else {
      const path = `${td.folder}/${c.fullName}.${td.suffix}`;
      let fileBody: string;
      if (c.type === "ApexClass" || c.type === "ApexTrigger") {
        const root = c.type;
        const apexBody = (c.metadata?.body as string | undefined) ?? (c.metadata?.content as string | undefined);
        if (!apexBody) throw new Error(`${c.type} requires metadata.body (source code)`);
        zip.file(path, apexBody);
        const metaXml = buildXmlDoc(root, {
          apiVersion,
          status: c.metadata?.status ?? "Active",
        });
        zip.file(`${path}-meta.xml`, metaXml);
      } else {
        const root = c.type;
        fileBody = c.xml ?? buildXmlDoc(root, c.metadata ?? {});
        zip.file(path, fileBody);
      }
      const set = pkgTypes.get(c.type) ?? new Set<string>();
      set.add(c.fullName);
      pkgTypes.set(c.type, set);
    }
  }

  // Emit nested-bearing CustomObject files (merged)
  for (const [obj, items] of nestedByObject) {
    const objMeta: Record<string, unknown> = {};
    for (const it of items) {
      const key = it.type === "CustomField" ? "fields"
        : it.type === "ValidationRule" ? "validationRules"
        : it.type === "RecordType" ? "recordTypes"
        : it.type === "ListView" ? "listViews"
        : it.type.charAt(0).toLowerCase() + it.type.slice(1) + "s";
      const arr = (objMeta[key] as Array<unknown>) ?? [];
      arr.push({ fullName: it.fullName, __raw: it.body });
      objMeta[key] = arr;
    }
    const xml = buildXmlDoc("CustomObject", objMeta);
    zip.file(`objects/${obj}.object`, xml);
    const set = pkgTypes.get("CustomObject") ?? new Set<string>();
    set.add(obj);
    pkgTypes.set("CustomObject", set);
  }

  zip.file("package.xml", buildPackageXml(pkgTypes, apiVersion));
  return zip.generateAsync({ type: "nodebuffer" });
}

interface DeployStatusResult {
  id: string;
  done: boolean;
  status: string;
  numberComponentsTotal?: number;
  numberComponentsDeployed?: number;
  numberComponentErrors?: number;
  details?: Record<string, unknown>;
}

async function pollDeploy(conn: Connection, deployId: string, intervalMs: number, timeoutMs: number): Promise<DeployStatusResult> {
  const start = Date.now();
  while (true) {
    const r = (await conn.metadata.checkDeployStatus(deployId, true)) as DeployStatusResult;
    if (r.done) return r;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Deploy timed out after ${timeoutMs}ms (deployId=${deployId}, status=${r.status})`);
    }
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}

export async function runDeploy(conn: Connection, input: DeployInput): Promise<MetadataResult> {
  const apiVersion = input.apiVersion ?? API_VERSION;
  const opts = input.options ?? {};
  const preview = {
    components: input.components.map((c) => ({ type: c.type, fullName: c.fullName })),
    options: opts,
    apiVersion,
  };
  if (!input.confirm) {
    return { mode: "dry-run", operation: "metadata.deploy", preview };
  }
  const zipBuf = await buildZip(input.components, apiVersion);
  const deployOpts: Record<string, unknown> = {};
  if (opts.checkOnly !== undefined) deployOpts.checkOnly = opts.checkOnly;
  if (opts.runTests !== undefined) deployOpts.runTests = opts.runTests;
  if (opts.testLevel !== undefined) deployOpts.testLevel = opts.testLevel;
  if (opts.rollbackOnError !== undefined) deployOpts.rollbackOnError = opts.rollbackOnError;
  if (opts.ignoreWarnings !== undefined) deployOpts.ignoreWarnings = opts.ignoreWarnings;
  const deployRes = (await conn.metadata.deploy(zipBuf, deployOpts as never)) as { id?: string };
  const deployId = deployRes.id;
  if (!deployId) throw new Error("Deploy did not return an id");
  const status = await pollDeploy(conn, deployId, opts.pollIntervalMs ?? 2000, opts.pollTimeoutMs ?? 180000);
  return { mode: "execute", operation: "metadata.deploy", preview, result: status };
}

export async function runValidateDeploy(conn: Connection, input: ValidateDeployInput): Promise<MetadataResult> {
  return runDeploy(conn, {
    components: input.components,
    apiVersion: input.apiVersion,
    options: {
      checkOnly: true,
      runTests: input.runTests,
      testLevel: input.testLevel,
      rollbackOnError: true,
      ignoreWarnings: false,
      pollIntervalMs: input.pollIntervalMs ?? 2000,
      pollTimeoutMs: input.pollTimeoutMs ?? 180000,
    },
    confirm: input.confirm,
  });
}

export async function runRetrieve(conn: Connection, input: RetrieveInput): Promise<unknown> {
  const apiVersion = input.apiVersion ?? API_VERSION;
  const retrieveReq = {
    apiVersion,
    unpackaged: {
      types: input.types.map((t) => ({ name: t.name, members: t.members })),
      version: apiVersion,
    },
  };
  const r = (await conn.metadata.retrieve(retrieveReq as never)) as { id?: string };
  if (!r.id) throw new Error("Retrieve did not return an id");
  // Poll for completion
  let status: { done?: boolean; status?: string; zipFile?: string } = {};
  const start = Date.now();
  while (true) {
    status = (await conn.metadata.checkRetrieveStatus(r.id)) as typeof status;
    if (status.done) break;
    if (Date.now() - start > 180000) throw new Error("Retrieve timed out");
    await new Promise((res) => setTimeout(res, 2000));
  }
  if (!status.zipFile) {
    return { id: r.id, status: status.status, files: [] };
  }
  const zip = await JSZip.loadAsync(Buffer.from(status.zipFile, "base64"));
  const files: Array<{ path: string; content: string }> = [];
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const content = await entry.async("string");
    files.push({ path, content });
  }
  return { id: r.id, status: status.status, fileCount: files.length, files };
}
