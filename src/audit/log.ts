import { mkdir, appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const AUDIT_DIR = join(homedir(), ".sfdc-mcp");
const AUDIT_FILE = join(AUDIT_DIR, "audit.jsonl");

export type AuditMode = "dry-run" | "execute";

export interface AuditEntry {
  ts: string;
  tool: string;
  mode: AuditMode;
  org?: string;
  input: unknown;
  result?: unknown;
  error?: string;
}

let dirReady = false;

export async function appendAudit(entry: Omit<AuditEntry, "ts">): Promise<void> {
  if (!dirReady) {
    await mkdir(AUDIT_DIR, { recursive: true });
    dirReady = true;
  }
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n";
  await appendFile(AUDIT_FILE, line, "utf8");
}

export const AUDIT_PATH = AUDIT_FILE;
