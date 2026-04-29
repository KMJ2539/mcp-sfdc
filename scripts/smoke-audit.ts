import { appendAudit, AUDIT_PATH } from "../src/audit/log.js";
import { readFile } from "node:fs/promises";

await appendAudit({ tool: "smoke.audit", mode: "dry-run", input: { foo: "bar" }, result: { ok: true } });
await appendAudit({ tool: "smoke.audit", mode: "execute", input: { foo: "bar" }, error: "simulated failure" });

const content = await readFile(AUDIT_PATH, "utf8");
const lines = content.trim().split("\n");
console.log(`AUDIT_PATH: ${AUDIT_PATH}`);
console.log(`Total entries: ${lines.length}`);
console.log(`Last 2 entries:`);
console.log(lines.slice(-2).join("\n"));
