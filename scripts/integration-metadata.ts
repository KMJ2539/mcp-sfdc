/**
 * Integration tests for Phase 1~6 metadata tools.
 *
 * Usage:
 *   SFDC_MCP_ORG=<scratch-alias> npx tsx scripts/integration-metadata.ts [phase]
 *
 *   phase = 1 | 2 | 3 | 4 | 5 | 6 | all (default: all)
 *
 * Requires a scratch/dev org. Creates and cleans up test artifacts named
 * with the prefix `SfdcMcpIT_`. Failures leave artifacts in place — you
 * can re-run with phase=cleanup, or delete manually.
 *
 * Each phase is independent. Run individually if a phase fails.
 */
import { getConnection } from "../src/auth/sf-cli-token.js";
import { runQuery } from "../src/tools/query.js";
import {
  createFieldInputSchema, createObjectInputSchema, deleteFieldInputSchema,
  updateFieldInputSchema, updateObjectInputSchema, addPicklistValuesInputSchema,
  runCreateField, runCreateObject, runDeleteField,
  runUpdateField, runUpdateObject, runAddPicklistValues,
} from "../src/tools/metadata.js";
import {
  describeObjectInputSchema, describeGlobalInputSchema, listFieldsInputSchema,
  runDescribeObject, runDescribeGlobal, runListFields,
} from "../src/tools/metadata-describe.js";
import {
  grantFieldFlsInputSchema, grantObjectPermsInputSchema, upsertPermissionSetInputSchema,
  runGrantFieldFls, runGrantObjectPerms, runUpsertPermissionSet,
} from "../src/tools/metadata-permissions.js";
import {
  upsertValidationRuleInputSchema, upsertListViewInputSchema, upsertCustomLabelInputSchema,
  runUpsertValidationRule, runUpsertListView, runUpsertCustomLabel,
} from "../src/tools/metadata-declarative.js";
import {
  upsertApexClassInputSchema, runUpsertApexClass,
} from "../src/tools/metadata-code.js";
import {
  validateDeployInputSchema, retrieveInputSchema,
  runRetrieve, runValidateDeploy,
} from "../src/tools/metadata-deploy.js";

const PREFIX = "SfdcMcpIT_";
const TEST_OBJECT = `${PREFIX}Obj__c`;
const TEST_FIELD = `${PREFIX}Field__c`;
const TEST_PICKLIST = `${PREFIX}Status__c`;
const TEST_PERMSET = `${PREFIX}PermSet`;
const TEST_VRULE = `${PREFIX}Required`;
const TEST_LISTVIEW = `${PREFIX}AllRecords`;
const TEST_LABEL = `${PREFIX}Label`;
const TEST_APEX_CLASS = `${PREFIX}Helper`;

const target = process.env.SFDC_MCP_ORG;
const phase = process.argv[2] ?? "all";

const conn = await getConnection(target);
console.error(`\n>>> Connected to ${conn.instanceUrl}`);
console.error(`>>> Phase: ${phase}\n`);

interface Step { name: string; fn: () => Promise<unknown>; }
const results: Array<{ name: string; ok: boolean; ms: number; error?: string }> = [];

async function run(steps: Step[]) {
  for (const s of steps) {
    const start = Date.now();
    try {
      const r = await s.fn();
      const ms = Date.now() - start;
      console.log(`✓ ${s.name} (${ms}ms)`);
      if (process.env.VERBOSE) console.log(JSON.stringify(r, null, 2));
      results.push({ name: s.name, ok: true, ms });
    } catch (err) {
      const ms = Date.now() - start;
      const msg = (err as Error).message ?? String(err);
      console.log(`✗ ${s.name} (${ms}ms) — ${msg}`);
      results.push({ name: s.name, ok: false, ms, error: msg });
    }
  }
}

// ----------------- PHASE 1: Describe -----------------
const phase1: Step[] = [
  {
    name: "describeObject(Account)",
    fn: () => runDescribeObject(conn, describeObjectInputSchema.parse({ sobject: "Account" })),
  },
  {
    name: "describeGlobal(customOnly, limit=20)",
    fn: () => runDescribeGlobal(conn, describeGlobalInputSchema.parse({ customOnly: true, limit: 20 })),
  },
  {
    name: "listFields(Account, namePattern='Name')",
    fn: () => runListFields(conn, listFieldsInputSchema.parse({ sobject: "Account", namePattern: "Name" })),
  },
];

// ----------------- PHASE 2: Update -----------------
const phase2: Step[] = [
  {
    name: "createObject(SfdcMcpIT_Obj__c) execute",
    fn: () => runCreateObject(conn, createObjectInputSchema.parse({
      fullName: TEST_OBJECT,
      label: "SfdcMcp IT Object",
      pluralLabel: "SfdcMcp IT Objects",
      sharingModel: "ReadWrite",
      grantFls: false,
      confirm: true,
    })),
  },
  {
    name: "createField(text) execute",
    fn: () => runCreateField(conn, createFieldInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_FIELD,
      label: "Test Field",
      type: "Text",
      length: 50,
      grantFls: false,
      confirm: true,
    })),
  },
  {
    name: "createField(picklist) execute",
    fn: () => runCreateField(conn, createFieldInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_PICKLIST,
      label: "Status",
      type: "Picklist",
      picklistValues: ["New", "Open"],
      grantFls: false,
      confirm: true,
    })),
  },
  {
    name: "updateField(label change) dry-run",
    fn: () => runUpdateField(conn, updateFieldInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_FIELD,
      label: "Test Field (renamed)",
      confirm: false,
    })),
  },
  {
    name: "updateField(label change) execute",
    fn: () => runUpdateField(conn, updateFieldInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_FIELD,
      label: "Test Field (renamed)",
      confirm: true,
    })),
  },
  {
    name: "updateObject(description) execute",
    fn: () => runUpdateObject(conn, updateObjectInputSchema.parse({
      fullName: TEST_OBJECT,
      description: "Updated by integration test",
      confirm: true,
    })),
  },
  {
    name: "addPicklistValues(['Closed','Won']) execute",
    fn: () => runAddPicklistValues(conn, addPicklistValuesInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_PICKLIST,
      values: [{ value: "Closed" }, { value: "Won" }],
      confirm: true,
    })),
  },
  {
    name: "verify picklist via metadata.read",
    fn: async () => {
      const r = await conn.metadata.read("CustomField", `${TEST_OBJECT}.${TEST_PICKLIST}`);
      const item = (Array.isArray(r) ? r[0] : r) as Record<string, unknown>;
      const valueSet = (item.valueSet as Record<string, unknown> | undefined) ?? {};
      const def = (valueSet.valueSetDefinition as Record<string, unknown> | undefined) ?? {};
      const vals = (((def.value as Array<Record<string, unknown>> | undefined) ?? []).map((v) => String(v.fullName))).sort();
      const expected = ["Closed", "New", "Open", "Won"];
      if (JSON.stringify(vals) !== JSON.stringify(expected)) {
        throw new Error(`picklist values mismatch: got ${JSON.stringify(vals)}`);
      }
      return { vals };
    },
  },
];

// ----------------- PHASE 3: Permissions -----------------
const phase3: Step[] = [
  {
    name: "upsertPermissionSet(create) execute",
    fn: () => runUpsertPermissionSet(conn, upsertPermissionSetInputSchema.parse({
      fullName: TEST_PERMSET,
      label: "SfdcMcp IT PermSet",
      description: "Integration test",
      objectPermissions: [{ object: TEST_OBJECT, allowRead: true, allowCreate: true, allowEdit: true }],
      fieldPermissions: [{ field: `${TEST_OBJECT}.${TEST_FIELD}`, readable: true, editable: true }],
      confirm: true,
    })),
  },
  {
    name: "grantFieldFls(to PermSet) execute",
    fn: () => runGrantFieldFls(conn, grantFieldFlsInputSchema.parse({
      field: `${TEST_OBJECT}.${TEST_PICKLIST}`,
      targets: { permissionSets: [TEST_PERMSET] },
      permission: { readable: true, editable: true },
      confirm: true,
    })),
  },
  {
    name: "grantObjectPerms(to PermSet) execute",
    fn: () => runGrantObjectPerms(conn, grantObjectPermsInputSchema.parse({
      object: TEST_OBJECT,
      targets: { permissionSets: [TEST_PERMSET] },
      permission: { allowRead: true, allowCreate: true, allowEdit: true },
      confirm: true,
    })),
  },
  {
    name: "upsertPermissionSet(merge update) execute",
    fn: () => runUpsertPermissionSet(conn, upsertPermissionSetInputSchema.parse({
      fullName: TEST_PERMSET,
      label: "SfdcMcp IT PermSet",
      description: "Updated description",
      fieldPermissions: [{ field: `${TEST_OBJECT}.${TEST_PICKLIST}`, readable: true, editable: false }],
      confirm: true,
    })),
  },
];

// ----------------- PHASE 4: Declarative -----------------
const phase4: Step[] = [
  {
    name: "upsertValidationRule(create) execute",
    fn: () => runUpsertValidationRule(conn, upsertValidationRuleInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_VRULE,
      errorConditionFormula: `ISBLANK(${TEST_FIELD})`,
      errorMessage: "Test field is required",
      active: true,
      confirm: true,
    })),
  },
  {
    name: "upsertValidationRule(idempotent re-run) execute",
    fn: () => runUpsertValidationRule(conn, upsertValidationRuleInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_VRULE,
      errorConditionFormula: `ISBLANK(${TEST_FIELD})`,
      errorMessage: "Test field is required (v2)",
      active: true,
      confirm: true,
    })),
  },
  {
    name: "upsertListView(create) execute",
    fn: () => runUpsertListView(conn, upsertListViewInputSchema.parse({
      sobject: TEST_OBJECT,
      fullName: TEST_LISTVIEW,
      label: "All IT Records",
      filterScope: "Everything",
      columns: ["NAME", TEST_FIELD],
      confirm: true,
    })),
  },
  {
    name: "upsertCustomLabel(create) execute",
    fn: () => runUpsertCustomLabel(conn, upsertCustomLabelInputSchema.parse({
      fullName: TEST_LABEL,
      value: "Hello from integration test",
      language: "en_US",
      confirm: true,
    })),
  },
];

// ----------------- PHASE 5: Code -----------------
const phase5: Step[] = [
  {
    name: "upsertApexClass(create) execute",
    fn: () => runUpsertApexClass(conn, upsertApexClassInputSchema.parse({
      fullName: TEST_APEX_CLASS,
      body: `public class ${TEST_APEX_CLASS} {\n    public static String hello() { return 'hi'; }\n}`,
      status: "Active",
      confirm: true,
    })),
  },
  {
    name: "upsertApexClass(update body) execute",
    fn: () => runUpsertApexClass(conn, upsertApexClassInputSchema.parse({
      fullName: TEST_APEX_CLASS,
      body: `public class ${TEST_APEX_CLASS} {\n    public static String hello() { return 'updated'; }\n    public static Integer two() { return 2; }\n}`,
      status: "Active",
      confirm: true,
    })),
  },
  {
    name: "verify apex class via Tooling SOQL",
    fn: () => runQuery(conn, {
      soql: `SELECT Name, Status, ApiVersion FROM ApexClass WHERE Name = '${TEST_APEX_CLASS}'`,
    }),
  },
];

// ----------------- PHASE 6: Bundle Deploy -----------------
const phase6: Step[] = [
  {
    name: "retrieve(ApexClass) execute",
    fn: () => runRetrieve(conn, retrieveInputSchema.parse({
      types: [{ name: "ApexClass", members: [TEST_APEX_CLASS] }],
    })),
  },
  {
    name: "validateDeploy(ApexClass new body) execute",
    fn: () => runValidateDeploy(conn, validateDeployInputSchema.parse({
      components: [
        {
          type: "ApexClass",
          fullName: `${TEST_APEX_CLASS}V2`,
          metadata: {
            body: `public class ${TEST_APEX_CLASS}V2 {\n    public static Integer answer() { return 42; }\n}`,
            status: "Active",
          },
        },
      ],
      confirm: true,
    })),
  },
];

// ----------------- CLEANUP -----------------
const cleanup: Step[] = [
  {
    name: "delete CustomField (picklist)",
    fn: () => runDeleteField(conn, deleteFieldInputSchema.parse({ sobject: TEST_OBJECT, fullName: TEST_PICKLIST, confirm: true })).catch(() => "skipped"),
  },
  {
    name: "delete CustomField (text)",
    fn: () => runDeleteField(conn, deleteFieldInputSchema.parse({ sobject: TEST_OBJECT, fullName: TEST_FIELD, confirm: true })).catch(() => "skipped"),
  },
  // CustomObject delete via raw metadata API — no public tool in this build (delete excluded by plan)
  {
    name: "delete CustomObject (raw)",
    fn: () => conn.metadata.delete("CustomObject", TEST_OBJECT).catch((e: Error) => `skipped: ${e.message}`),
  },
  {
    name: "delete PermissionSet (raw)",
    fn: () => conn.metadata.delete("PermissionSet", TEST_PERMSET).catch((e: Error) => `skipped: ${e.message}`),
  },
  {
    name: "delete CustomLabel (raw)",
    fn: () => conn.metadata.delete("CustomLabel", TEST_LABEL).catch((e: Error) => `skipped: ${e.message}`),
  },
  {
    name: "delete ApexClass (raw)",
    fn: () => conn.metadata.delete("ApexClass", TEST_APEX_CLASS).catch((e: Error) => `skipped: ${e.message}`),
  },
  {
    name: "delete ApexClass V2 (raw)",
    fn: () => conn.metadata.delete("ApexClass", `${TEST_APEX_CLASS}V2`).catch((e: Error) => `skipped: ${e.message}`),
  },
];

// ----------------- RUNNER -----------------
const phaseMap: Record<string, Step[]> = {
  "1": phase1,
  "2": phase2,
  "3": phase3,
  "4": phase4,
  "5": phase5,
  "6": phase6,
  cleanup,
};

if (phase === "all") {
  console.log("\n--- PHASE 1: Describe ---"); await run(phase1);
  console.log("\n--- PHASE 2: Update ---"); await run(phase2);
  console.log("\n--- PHASE 3: Permissions ---"); await run(phase3);
  console.log("\n--- PHASE 4: Declarative ---"); await run(phase4);
  console.log("\n--- PHASE 5: Code ---"); await run(phase5);
  console.log("\n--- PHASE 6: Bundle ---"); await run(phase6);
  console.log("\n--- CLEANUP ---"); await run(cleanup);
} else if (phaseMap[phase]) {
  console.log(`\n--- PHASE ${phase} ---`);
  await run(phaseMap[phase]);
} else {
  console.error(`Unknown phase: ${phase}. Use 1|2|3|4|5|6|cleanup|all`);
  process.exit(1);
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n=== Summary: ${passed}/${results.length} passed, ${failed} failed ===`);
if (failed > 0) {
  console.log("\nFailures:");
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  ✗ ${r.name}: ${r.error}`);
  }
  process.exit(1);
}
