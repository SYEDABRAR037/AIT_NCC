export interface ApiBaseUrlOptions {
  envUrl?: string;
  savedBase?: string;
  windowBase?: string;
  hostname?: string;
  previewMode?: boolean;
}
export function resolveApiBaseUrl(options: ApiBaseUrlOptions): string;
export interface ApiRequestUrlOptions {
  apiBaseUrl?: string;
  hostname?: string;
}
export function resolveApiRequestUrl(endpoint: string, options: ApiRequestUrlOptions): string;
export function parseJsonApiResponse(response: Response, endpoint: string): Promise<any>;
