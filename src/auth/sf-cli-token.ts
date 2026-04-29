import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Connection } from "jsforce";
import { API_VERSION } from "../config.js";

const execFileP = promisify(execFile);

interface SfOrgEntry {
  alias?: string;
  username: string;
  accessToken: string;
  instanceUrl: string;
  orgId: string;
  connectedStatus?: string;
}

interface SfOrgListResult {
  status: number;
  result: {
    nonScratchOrgs?: SfOrgEntry[];
    scratchOrgs?: SfOrgEntry[];
    other?: SfOrgEntry[];
    devHubs?: SfOrgEntry[];
    sandboxes?: SfOrgEntry[];
  };
}

async function listOrgs(): Promise<SfOrgEntry[]> {
  // shell: true required on Windows so `sf` resolves to sf.cmd.
  // Args are hardcoded — no injection surface.
  const { stdout } = await execFileP("sf", ["org", "list", "--json"], {
    shell: true,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout) as SfOrgListResult;
  const r = parsed.result ?? {};
  return [
    ...(r.nonScratchOrgs ?? []),
    ...(r.scratchOrgs ?? []),
    ...(r.other ?? []),
    ...(r.devHubs ?? []),
    ...(r.sandboxes ?? []),
  ];
}

export async function getConnection(aliasOrUsername?: string): Promise<Connection> {
  const orgs = await listOrgs();
  if (orgs.length === 0) {
    throw new Error("No authenticated SF orgs. Run: sf org login web --alias <name>");
  }

  let target: SfOrgEntry | undefined;
  if (aliasOrUsername) {
    target = orgs.find(
      (o) => o.alias === aliasOrUsername || o.username === aliasOrUsername,
    );
    if (!target) {
      const known = orgs.map((o) => o.alias ?? o.username).join(", ");
      throw new Error(`Org "${aliasOrUsername}" not found. Known: ${known}`);
    }
  } else {
    target = orgs.find((o) => o.connectedStatus === "Connected") ?? orgs[0];
  }

  return new Connection({
    instanceUrl: target.instanceUrl,
    accessToken: target.accessToken,
    version: API_VERSION,
  });
}
