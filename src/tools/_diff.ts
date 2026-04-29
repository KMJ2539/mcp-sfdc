export interface MetaDiff {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  changed: string[];
  warnings?: string[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isPlainObject(a) && isPlainObject(b)) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function buildDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): MetaDiff {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (!shallowEqual(before[k], after[k])) changed.push(k);
  }
  return { before, after, changed };
}

export function mergeDefined<T extends Record<string, unknown>>(
  base: T,
  patch: Partial<T>,
): T {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}
