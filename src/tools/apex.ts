import { z } from "zod";
import type { Connection } from "jsforce";

export const apexExecuteInputSchema = z.object({
  code: z.string().min(1).describe("Anonymous Apex code to execute"),
  confirm: z.boolean().optional().default(false).describe("Must be true to execute. Default false = dry-run (returns the code unchanged)."),
});

export type ApexExecuteInput = z.infer<typeof apexExecuteInputSchema>;

export interface ApexExecuteResult {
  mode: "dry-run" | "execute";
  code: string;
  compiled?: boolean;
  success?: boolean;
  line?: number;
  column?: number;
  compileProblem?: string | null;
  exceptionMessage?: string | null;
  exceptionStackTrace?: string | null;
}

export async function runApexExecute(conn: Connection, input: ApexExecuteInput): Promise<ApexExecuteResult> {
  if (!input.confirm) {
    return { mode: "dry-run", code: input.code };
  }
  const r = await conn.tooling.executeAnonymous(input.code);
  return {
    mode: "execute",
    code: input.code,
    compiled: r.compiled,
    success: r.success,
    line: r.line,
    column: r.column,
    compileProblem: (r.compileProblem ?? null) as string | null,
    exceptionMessage: (r.exceptionMessage ?? null) as string | null,
    exceptionStackTrace: (r.exceptionStackTrace ?? null) as string | null,
  };
}
