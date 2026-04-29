import { getConnection } from "../src/auth/sf-cli-token.js";
import { runCreateField, runDeleteField } from "../src/tools/metadata.js";
import { runQuery } from "../src/tools/query.js";

const target = process.env.SFDC_MCP_ORG ?? "sfdc-mcp";
const conn = await getConnection(target);
console.error(`Connected: ${conn.instanceUrl}\n`);

console.log("=== createField (Text formula) execute ===");
const r = await runCreateField(conn, {
  sobject: "Account",
  fullName: "SfdcMcpFormula__c",
  label: "sfdc-mcp Formula",
  type: "Text",
  formula: '"Hello " & Name',
  description: "Smoke test formula field",
  confirm: true,
});
console.log(JSON.stringify(r, null, 2));

console.log("\n=== verify by SOQL on an existing Account ===");
const v = await runQuery(conn, {
  soql: "SELECT Id, Name, SfdcMcpFormula__c FROM Account LIMIT 1",
});
console.log(JSON.stringify(v, null, 2));

console.log("\n=== cleanup ===");
console.log(JSON.stringify(
  await runDeleteField(conn, { sobject: "Account", fullName: "SfdcMcpFormula__c", confirm: true }),
  null, 2
));
