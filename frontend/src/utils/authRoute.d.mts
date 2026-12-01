export type AuthPage = 'login' | 'register';

export function getAuthPageFromPath(pathname: string): AuthPage | null;
export function getPathForAuthPage(page: AuthPage | null): string;
