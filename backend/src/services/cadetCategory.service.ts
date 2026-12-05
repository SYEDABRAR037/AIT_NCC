export type CadetCategoryValue = 'SW' | 'SD';

/** Never infer the institutional division from a cadet name or identifier. */
export function parseCadetCategory(value: unknown): CadetCategoryValue | null | undefined {
  if (value === 'SW' || value === 'SD') return value;
  if (value === null) return null;
  return undefined;
}

export function isCategoryEvidenceReference(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 8 && value.trim().length <= 200;
}

export function parseUniqueCadetIds(value: unknown, limit = 200): string[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > limit) return undefined;
  if (value.some((id) => typeof id !== 'string' || !id.trim())) return undefined;
  const ids = value.map((id) => id.trim());
  return new Set(ids).size === ids.length ? ids : undefined;
}

export function categoryDisplayName(value: string | null | undefined): string {
  if (value === 'SW') return 'Senior Wing';
  if (value === 'SD') return 'Senior Division';
  return 'Unclassified';
}
