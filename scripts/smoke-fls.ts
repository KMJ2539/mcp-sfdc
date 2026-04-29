import { getConnection } from "../src/auth/sf-cli-token.js";
import { runCreateField, runDeleteField } from "../src/tools/metadata.js";

const conn = await getConnection(process.env.SFDC_MCP_ORG ?? "sfdc-mcp");
console.error(`Connected: ${conn.instanceUrl}\n`);

console.log("=== createField + auto-FLS ===");
const r = await runCreateField(conn, {
  sobject: "Account",
  fullName: "SfdcMcpFls__c",
  label: "sfdc-mcp FLS Test",
  type: "Text",
  length: 30,
  confirm: true,
  // grantFls default true
});
console.log(JSON.stringify(r, null, 2));

console.log("\n=== cleanup ===");
console.log(JSON.stringify(
  await runDeleteField(conn, { sobject: "Account", fullName: "SfdcMcpFls__c", confirm: true }),
  null, 2
));
