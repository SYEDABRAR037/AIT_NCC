const AUTH_ROUTES = new Map([
  ['/login', 'login'],
  ['/register', 'register'],
]);

export function getAuthPageFromPath(pathname) {
  return AUTH_ROUTES.get(pathname.replace(/\/$/, '')) || null;
}

export function getPathForAuthPage(page) {
  if (page === 'login' || page === 'register') return `/${page}`;
  return '/';
}
