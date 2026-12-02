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

export function categoryDisplayName(value: string | null | undefined): string {
  if (value === 'SW') return 'Senior Wing';
  if (value === 'SD') return 'Senior Division';
  return 'Unclassified';
}
