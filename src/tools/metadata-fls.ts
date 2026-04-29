import type { Connection } from "jsforce";
import { API_VERSION } from "../config.js";

export interface FlsGrantSummary {
  profileCount: number;
  succeeded: number;
  failed: number;
  errors: Array<{ profile: string; message: string }>;
}

async function listProfileFullNames(conn: Connection): Promise<string[]> {
  const items = await conn.metadata.list([{ type: "Profile", folder: null as unknown as string }], API_VERSION);
  const arr = Array.isArray(items) ? items : items ? [items] : [];
  return arr
    .map((it) => (it as { fullName?: string }).fullName)
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

function chunked<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

interface SaveLike {
  fullName?: string;
  success: boolean;
  errors?: Array<{ message?: string; statusCode?: string }> | { message?: string; statusCode?: string };
}

function flatten(r: SaveLike | SaveLike[] | undefined): SaveLike[] {
  if (!r) return [];
  return Array.isArray(r) ? r : [r];
}

export async function grantFieldFlsToAllProfiles(
  conn: Connection,
  fieldFullName: string,
  editable: boolean,
): Promise<FlsGrantSummary> {
  const profiles = await listProfileFullNames(conn);
  const summary: FlsGrantSummary = {
    profileCount: profiles.length,
    succeeded: 0,
    failed: 0,
    errors: [],
  };

  for (const chunk of chunked(profiles, 10)) {
    const payload = chunk.map((fullName) => ({
      fullName,
      fieldPermissions: [{ field: fieldFullName, readable: true, editable }],
    }));
    const r = (await conn.metadata.update("Profile", payload)) as SaveLike | SaveLike[];
    flatten(r).forEach((res, idx) => {
      if (res.success) {
        summary.succeeded += 1;
      } else {
        summary.failed += 1;
        const errs = Array.isArray(res.errors) ? res.errors : res.errors ? [res.errors] : [];
        const msg = errs.map((e) => `[${e.statusCode ?? "?"}] ${e.message ?? ""}`).join("; ") || "unknown error";
        summary.errors.push({ profile: res.fullName ?? chunk[idx] ?? "(unknown)", message: msg });
      }
    });
  }
  return summary;
}

export async function grantObjectPermsToAllProfiles(
  conn: Connection,
  objectName: string,
): Promise<FlsGrantSummary> {
  const profiles = await listProfileFullNames(conn);
  const summary: FlsGrantSummary = {
    profileCount: profiles.length,
    succeeded: 0,
    failed: 0,
    errors: [],
  };

  for (const chunk of chunked(profiles, 10)) {
    const payload = chunk.map((fullName) => ({
      fullName,
      objectPermissions: [
        {
          object: objectName,
          allowRead: true,
          allowCreate: true,
          allowEdit: true,
          allowDelete: true,
          viewAllRecords: false,
          modifyAllRecords: false,
        },
      ],
    }));
    const r = (await conn.metadata.update("Profile", payload)) as SaveLike | SaveLike[];
    flatten(r).forEach((res, idx) => {
      if (res.success) {
        summary.succeeded += 1;
      } else {
        summary.failed += 1;
        const errs = Array.isArray(res.errors) ? res.errors : res.errors ? [res.errors] : [];
        const msg = errs.map((e) => `[${e.statusCode ?? "?"}] ${e.message ?? ""}`).join("; ") || "unknown error";
        summary.errors.push({ profile: res.fullName ?? chunk[idx] ?? "(unknown)", message: msg });
      }
    });
  }
  return summary;
}
