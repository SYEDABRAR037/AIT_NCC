export function isLoopbackHost(hostname?: string): boolean;
export function isLocalVolunteerUiEnabled(input: {
  development: boolean;
  flag?: string;
  hostname?: string;
}): boolean;
export function localReadinessMessage(reason?: string): string;
export function isLocalScannerReady(input: {
  localMode: boolean;
  readiness?: { reason?: string; modelReady?: boolean } | null;
}): boolean;
