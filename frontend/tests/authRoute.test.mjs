import assert from 'node:assert/strict';
import { getAuthPageFromPath, getPathForAuthPage } from '../src/utils/authRoute.mjs';

assert.equal(getAuthPageFromPath('/login'), 'login');
assert.equal(getAuthPageFromPath('/login/'), 'login');
assert.equal(getAuthPageFromPath('/register'), 'register');
assert.equal(getAuthPageFromPath('/register/'), 'register');
assert.equal(getAuthPageFromPath('/'), null);
assert.equal(getAuthPageFromPath('/login/extra'), null);
assert.equal(getPathForAuthPage('login'), '/login');
assert.equal(getPathForAuthPage('register'), '/register');
assert.equal(getPathForAuthPage(null), '/');

console.log('Authentication direct-route tests passed.');
