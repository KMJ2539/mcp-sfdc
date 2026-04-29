import { getConnection } from "../src/auth/sf-cli-token.js";
import { runQuery } from "../src/tools/query.js";

const target = process.env.SFDC_MCP_ORG ?? "sfdc-mcp";
const conn = await getConnection(target);
console.error(`Connected: ${conn.instanceUrl}`);
const out = await runQuery(conn, { soql: "SELECT Id, Name FROM Account LIMIT 3" });
console.log(JSON.stringify(out, null, 2));
