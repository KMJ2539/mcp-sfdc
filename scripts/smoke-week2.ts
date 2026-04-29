import { getConnection } from "../src/auth/sf-cli-token.js";
import { runCreate, runUpdate, runDelete } from "../src/tools/records.js";
import { runApexExecute } from "../src/tools/apex.js";

const target = process.env.SFDC_MCP_ORG ?? "sfdc-mcp";
const conn = await getConnection(target);
console.error(`Connected: ${conn.instanceUrl}\n`);

// 1. dry-run create
console.log("=== records.create dry-run ===");
console.log(JSON.stringify(
  await runCreate(conn, { sobject: "Account", fields: { Name: "sfdc-mcp test" }, confirm: false }),
  null, 2
));

// 2. execute create
console.log("\n=== records.create execute ===");
const created = await runCreate(conn, { sobject: "Account", fields: { Name: "sfdc-mcp test" }, confirm: true }) as {
  result: { id: string; success: boolean };
};
console.log(JSON.stringify(created, null, 2));
const newId = created.result.id;

// 3. update
console.log("\n=== records.update execute ===");
console.log(JSON.stringify(
  await runUpdate(conn, { sobject: "Account", id: newId, fields: { Name: "sfdc-mcp test (updated)" }, confirm: true }),
  null, 2
));

// 4. apex.execute
console.log("\n=== apex.execute (execute) ===");
console.log(JSON.stringify(
  await runApexExecute(conn, { code: "System.debug('hello from sfdc-mcp');", confirm: true }),
  null, 2
));

// 5. delete cleanup
console.log("\n=== records.delete execute (cleanup) ===");
console.log(JSON.stringify(
  await runDelete(conn, { sobject: "Account", ids: [newId], confirm: true }),
  null, 2
));
