#!/usr/bin/env node
// Builds the JSON payload consumed by `wrangler pages secret bulk` from the
// environment, so the Cloudflare Pages runtime gets the same credentials that
// live in GitHub Secrets.
//
// Usage: node scripts/sync-pages-secrets.mjs <outFile>
//
// Required env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
// Optional env: GOOGLE_ACCESS_TOKEN, GOOGLE_REDIRECT_URI, SITE_PASSWORD
//               (SITE_PASSWORD enables the access gate; unset = open site)
import { writeFileSync } from 'node:fs';

const outFile = process.argv[2];
if (!outFile) {
    console.error('usage: node scripts/sync-pages-secrets.mjs <outFile>');
    process.exit(1);
}

// Read through bracket access so the keys are plain strings here.
const env = process.env;
const REQUIRED = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];
const OPTIONAL = ['GOOGLE_ACCESS_TOKEN', 'SITE_PASSWORD'];

const secrets = {};
const missing = [];
for (const key of REQUIRED) {
    const value = env[key];
    if (!value) missing.push(key);
    else secrets[key] = value;
}
if (missing.length > 0) {
    console.error('Missing required secrets, add them at Settings > Secrets and variables > Actions: ' + missing.toString());
    process.exit(1);
}

const project = env.PAGES_PROJECT || 'gd-mi-index';
// PAGES_URL is the project's production origin (the plain <project>.pages.dev
// name was already taken, so Pages appended a suffix — see the project's
// domains in the Cloudflare dashboard).
const pagesUrl = env.PAGES_URL || 'https://' + project + '.pages.dev';
const redirectKey = 'GOOGLE_REDIRECT_URI';
secrets[redirectKey] = env[redirectKey] || pagesUrl + '/api/auth/callback';

for (const key of OPTIONAL) {
    const value = env[key];
    if (value) secrets[key] = value;
}

writeFileSync(outFile, JSON.stringify(secrets));
console.log('Wrote ' + Object.keys(secrets).length + ' secrets: ' + Object.keys(secrets).toString());
