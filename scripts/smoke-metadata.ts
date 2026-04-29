import { getConnection } from "../src/auth/sf-cli-token.js";
import { runCreateField, runDeleteField } from "../src/tools/metadata.js";
import { runQuery } from "../src/tools/query.js";

const target = process.env.SFDC_MCP_ORG ?? "sfdc-mcp";
const conn = await getConnection(target);
console.error(`Connected: ${conn.instanceUrl}\n`);

// 1. dry-run create
console.log("=== metadata.createField dry-run ===");
console.log(JSON.stringify(
  await runCreateField(conn, {
    sobject: "Account",
    fullName: "SfdcMcpTest__c",
    label: "sfdc-mcp Test",
    type: "Text",
    length: 50,
    description: "Created by sfdc-mcp smoke test",
    confirm: false,
  }),
  null, 2
));

// 2. execute create
console.log("\n=== metadata.createField execute ===");
const created = await runCreateField(conn, {
  sobject: "Account",
  fullName: "SfdcMcpTest__c",
  label: "sfdc-mcp Test",
  type: "Text",
  length: 50,
  description: "Created by sfdc-mcp smoke test",
  confirm: true,
});
console.log(JSON.stringify(created, null, 2));

// 3. verify with describe via query (FieldDefinition is queryable)
console.log("\n=== verify via Tooling FieldDefinition ===");
const verify = await runQuery(conn, {
  soql: "SELECT QualifiedApiName, Label, DataType FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName='Account' AND QualifiedApiName='SfdcMcpTest__c'",
});
console.log(JSON.stringify(verify, null, 2));

// 4. cleanup
console.log("\n=== metadata.deleteField execute ===");
console.log(JSON.stringify(
  await runDeleteField(conn, { sobject: "Account", fullName: "SfdcMcpTest__c", confirm: true }),
  null, 2
));
