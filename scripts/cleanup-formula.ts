import { getConnection } from "../src/auth/sf-cli-token.js";
import { runDeleteField } from "../src/tools/metadata.js";

const conn = await getConnection(process.env.SFDC_MCP_ORG ?? "sfdc-mcp");
console.log(JSON.stringify(
  await runDeleteField(conn, { sobject: "Account", fullName: "SfdcMcpFormula__c", confirm: true }),
  null, 2
));
