#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { zodToJsonSchema } from "zod-to-json-schema";
import { z, ZodTypeAny } from "zod";
import { getConnection } from "./auth/sf-cli-token.js";
import { queryInputSchema, runQuery } from "./tools/query.js";
import {
  createInputSchema,
  updateInputSchema,
  deleteInputSchema,
  runCreate,
  runUpdate,
  runDelete,
} from "./tools/records.js";
import { apexExecuteInputSchema, runApexExecute } from "./tools/apex.js";
import {
  createFieldInputSchema,
  createObjectInputSchema,
  deleteFieldInputSchema,
  updateFieldInputSchema,
  updateObjectInputSchema,
  addPicklistValuesInputSchema,
  runCreateField,
  runCreateObject,
  runDeleteField,
  runUpdateField,
  runUpdateObject,
  runAddPicklistValues,
} from "./tools/metadata.js";
import {
  describeObjectInputSchema,
  describeGlobalInputSchema,
  listFieldsInputSchema,
  runDescribeObject,
  runDescribeGlobal,
  runListFields,
} from "./tools/metadata-describe.js";
import {
  grantFieldFlsInputSchema,
  grantObjectPermsInputSchema,
  upsertPermissionSetInputSchema,
  runGrantFieldFls,
  runGrantObjectPerms,
  runUpsertPermissionSet,
} from "./tools/metadata-permissions.js";
import {
  upsertValidationRuleInputSchema,
  upsertRecordTypeInputSchema,
  upsertLayoutAssignmentInputSchema,
  upsertListViewInputSchema,
  upsertCustomLabelInputSchema,
  runUpsertValidationRule,
  runUpsertRecordType,
  runUpsertLayoutAssignment,
  runUpsertListView,
  runUpsertCustomLabel,
} from "./tools/metadata-declarative.js";
import {
  upsertApexClassInputSchema,
  upsertApexTriggerInputSchema,
  upsertFlowInputSchema,
  runUpsertApexClass,
  runUpsertApexTrigger,
  runUpsertFlow,
} from "./tools/metadata-code.js";
import {
  deployInputSchema,
  validateDeployInputSchema,
  retrieveInputSchema,
  runDeploy,
  runValidateDeploy,
  runRetrieve,
} from "./tools/metadata-deploy.js";
import { appendAudit, AUDIT_PATH } from "./audit/log.js";

const ORG = process.env.SFDC_MCP_ORG;

const server = new Server(
  { name: "sfdc-mcp", version: "0.0.2" },
  { capabilities: { tools: {} } },
);

type Conn = Awaited<ReturnType<typeof getConnection>>;

interface ToolDef {
  name: string;
  description: string;
  schema: ZodTypeAny;
  isWrite: boolean;
  run: (conn: Conn, input: never) => Promise<unknown>;
}

function tool<S extends ZodTypeAny>(def: {
  name: string;
  description: string;
  schema: S;
  isWrite: boolean;
  run: (conn: Conn, input: z.infer<S>) => Promise<unknown>;
}): ToolDef {
  return def as unknown as ToolDef;
}

const TOOLS = [
  tool({
    name: "query",
    description: "Run a SOQL query against the connected Salesforce org. Read-only.",
    schema: queryInputSchema,
    isWrite: false,
    run: runQuery,
  }),
  tool({
    name: "records.create",
    description:
      "Create one Salesforce record. Default dry-run; pass confirm=true to execute. Audited.",
    schema: createInputSchema,
    isWrite: true,
    run: runCreate,
  }),
  tool({
    name: "records.update",
    description:
      "Update one Salesforce record by Id. Default dry-run; pass confirm=true to execute. Audited.",
    schema: updateInputSchema,
    isWrite: true,
    run: runUpdate,
  }),
  tool({
    name: "records.delete",
    description:
      "Delete Salesforce records by Id (1-200). Default dry-run; pass confirm=true to execute. Audited.",
    schema: deleteInputSchema,
    isWrite: true,
    run: runDelete,
  }),
  tool({
    name: "apex.execute",
    description:
      "Execute Anonymous Apex via the Tooling API. Default dry-run; pass confirm=true to execute. Audited.",
    schema: apexExecuteInputSchema,
    isWrite: true,
    run: runApexExecute,
  }),
  tool({
    name: "metadata.createField",
    description:
      "Create a custom field on an sObject via the Metadata API. Default dry-run; pass confirm=true to execute. Audited.",
    schema: createFieldInputSchema,
    isWrite: true,
    run: runCreateField,
  }),
  tool({
    name: "metadata.createObject",
    description:
      "Create a Custom Object via the Metadata API. Default dry-run; pass confirm=true to execute. Audited.",
    schema: createObjectInputSchema,
    isWrite: true,
    run: runCreateObject,
  }),
  tool({
    name: "metadata.deleteField",
    description:
      "Delete a custom field. Default dry-run; pass confirm=true to execute. Audited.",
    schema: deleteFieldInputSchema,
    isWrite: true,
    run: runDeleteField,
  }),
  // Phase 1: Describe (read-only)
  tool({
    name: "metadata.describeObject",
    description: "Describe a single sObject — fields, types, picklist values, relationships. Read-only.",
    schema: describeObjectInputSchema,
    isWrite: false,
    run: runDescribeObject,
  }),
  tool({
    name: "metadata.describeGlobal",
    description: "List all sObjects in the org with optional custom-only / name pattern filter. Read-only.",
    schema: describeGlobalInputSchema,
    isWrite: false,
    run: runDescribeGlobal,
  }),
  tool({
    name: "metadata.listFields",
    description: "Slim field listing for an sObject (subset of describeObject). Read-only.",
    schema: listFieldsInputSchema,
    isWrite: false,
    run: runListFields,
  }),
  // Phase 2: Update
  tool({
    name: "metadata.updateField",
    description: "Update a CustomField via read-modify-write. Default dry-run; pass confirm=true to execute. Audited.",
    schema: updateFieldInputSchema,
    isWrite: true,
    run: runUpdateField,
  }),
  tool({
    name: "metadata.updateObject",
    description: "Update a CustomObject (label, sharingModel, description). Default dry-run; pass confirm=true. Audited.",
    schema: updateObjectInputSchema,
    isWrite: true,
    run: runUpdateObject,
  }),
  tool({
    name: "metadata.addPicklistValues",
    description: "Append values to a picklist field (preserves existing). Default dry-run; pass confirm=true. Audited.",
    schema: addPicklistValuesInputSchema,
    isWrite: true,
    run: runAddPicklistValues,
  }),
  // Phase 3: Permissions
  tool({
    name: "metadata.grantFieldFls",
    description: "Grant FLS for a field to specific Profiles and/or PermissionSets. Default dry-run; confirm=true. Audited.",
    schema: grantFieldFlsInputSchema,
    isWrite: true,
    run: runGrantFieldFls,
  }),
  tool({
    name: "metadata.grantObjectPerms",
    description: "Grant object CRUD (no delete) to Profiles/PermSets. Default dry-run; confirm=true. Audited.",
    schema: grantObjectPermsInputSchema,
    isWrite: true,
    run: runGrantObjectPerms,
  }),
  tool({
    name: "metadata.upsertPermissionSet",
    description: "Create or update a PermissionSet (merge by default, replace=true to overwrite). Default dry-run; confirm=true. Audited.",
    schema: upsertPermissionSetInputSchema,
    isWrite: true,
    run: runUpsertPermissionSet,
  }),
  // Phase 4: Declarative
  tool({
    name: "metadata.upsertValidationRule",
    description: "Create or update a ValidationRule. Default dry-run; confirm=true. Audited.",
    schema: upsertValidationRuleInputSchema,
    isWrite: true,
    run: runUpsertValidationRule,
  }),
  tool({
    name: "metadata.upsertRecordType",
    description: "Create or update a RecordType. Default dry-run; confirm=true. Audited.",
    schema: upsertRecordTypeInputSchema,
    isWrite: true,
    run: runUpsertRecordType,
  }),
  tool({
    name: "metadata.upsertLayoutAssignment",
    description: "Add or replace a layout assignment on a Profile. Default dry-run; confirm=true. Audited.",
    schema: upsertLayoutAssignmentInputSchema,
    isWrite: true,
    run: runUpsertLayoutAssignment,
  }),
  tool({
    name: "metadata.upsertListView",
    description: "Create or update a ListView. Default dry-run; confirm=true. Audited.",
    schema: upsertListViewInputSchema,
    isWrite: true,
    run: runUpsertListView,
  }),
  tool({
    name: "metadata.upsertCustomLabel",
    description: "Create or update a CustomLabel. Default dry-run; confirm=true. Audited.",
    schema: upsertCustomLabelInputSchema,
    isWrite: true,
    run: runUpsertCustomLabel,
  }),
  // Phase 5: Code
  tool({
    name: "metadata.upsertApexClass",
    description: "Create or update an ApexClass (full body). Default dry-run; confirm=true. Audited.",
    schema: upsertApexClassInputSchema,
    isWrite: true,
    run: runUpsertApexClass,
  }),
  tool({
    name: "metadata.upsertApexTrigger",
    description: "Create or update an ApexTrigger (full body). Default dry-run; confirm=true. Audited.",
    schema: upsertApexTriggerInputSchema,
    isWrite: true,
    run: runUpsertApexTrigger,
  }),
  tool({
    name: "metadata.upsertFlow",
    description: "Create or update a Flow (creates new active version on update). Default dry-run; confirm=true. Audited.",
    schema: upsertFlowInputSchema,
    isWrite: true,
    run: runUpsertFlow,
  }),
  // Phase 6: Bundle deploy/retrieve
  tool({
    name: "metadata.deploy",
    description: "Bundle deploy multiple metadata components atomically via Metadata API. Default dry-run; confirm=true. Audited.",
    schema: deployInputSchema,
    isWrite: true,
    run: runDeploy,
  }),
  tool({
    name: "metadata.validateDeploy",
    description: "Validate-only deploy (checkOnly=true). Default dry-run; confirm=true. Audited.",
    schema: validateDeployInputSchema,
    isWrite: true,
    run: runValidateDeploy,
  }),
  tool({
    name: "metadata.retrieve",
    description: "Retrieve metadata components from org as files. Read operation but uses deploy API. Audited.",
    schema: retrieveInputSchema,
    isWrite: false,
    run: runRetrieve,
  }),
] as const;

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: zodToJsonSchema(t.schema, { target: "jsonSchema7", $refStrategy: "none" }) as Record<string, unknown>,
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const def = TOOL_BY_NAME.get(req.params.name);
  if (!def) {
    throw new Error(`Unknown tool: ${req.params.name}`);
  }
  const input = def.schema.parse(req.params.arguments ?? {});
  const conn = await getConnection(ORG);

  try {
    const result = await def.run(conn, input as never);
    if (def.isWrite) {
      const mode = (input as { confirm?: boolean }).confirm ? "execute" : "dry-run";
      await appendAudit({ tool: def.name, mode, org: ORG, input, result });
    }
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    const e = err as { errorCode?: string; message?: string };
    const msg = `Salesforce error${e.errorCode ? ` [${e.errorCode}]` : ""}: ${e.message ?? String(err)}`;
    if (def.isWrite) {
      await appendAudit({
        tool: def.name,
        mode: (input as { confirm?: boolean }).confirm ? "execute" : "dry-run",
        org: ORG,
        input,
        error: msg,
      });
    }
    return {
      isError: true,
      content: [{ type: "text", text: msg }],
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`sfdc-mcp running. Org: ${ORG ?? "(default)"}. Audit: ${AUDIT_PATH}`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
