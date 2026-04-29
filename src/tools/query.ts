import { z } from "zod";
import type { Connection } from "jsforce";

export const queryInputSchema = z.object({
  soql: z.string().min(1).describe("SOQL query string. Example: SELECT Id, Name FROM Account LIMIT 5"),
  limit: z.number().int().positive().max(2000).optional().describe("Max records to return (default 200, hard cap 2000)"),
});

export type QueryInput = z.infer<typeof queryInputSchema>;

export async function runQuery(conn: Connection, input: QueryInput) {
  const { soql, limit = 200 } = input;
  const result = await conn.query(soql);
  const records = result.records.slice(0, limit).map((r: Record<string, unknown>) => {
    const { attributes, ...rest } = r;
    void attributes;
    return rest;
  });
  return {
    totalSize: result.totalSize,
    done: result.done,
    returned: records.length,
    records,
  };
}
