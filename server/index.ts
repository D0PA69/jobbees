import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app';
import { readAndValidateRuntimeConfig } from './config';
import { bootstrapEnvAdminIfConfigured, openDatabase } from './db';

const config = readAndValidateRuntimeConfig();
if (config.errors.length > 0) {
  for (const err of config.errors) {
    console.error(`[config:error] ${err}`);
  }
  process.exit(1);
}
for (const warn of config.warnings) {
  console.warn(`[config:notice] ${warn}`);
}

const DB_PATH = config.dbPath.startsWith('.')
  ? resolve(process.cwd(), config.dbPath)
  : config.dbPath;
const VAULT_DIR = process.env.JOBBEES_VAULT_DIR || resolve(dirname(DB_PATH), 'vault');
const DIST_DIR = resolve(process.cwd(), 'dist');

const db = openDatabase(DB_PATH);
await bootstrapEnvAdminIfConfigured(db);

const app = createApp({
  db,
  resumeVaultDir: VAULT_DIR,
  serveStaticDir: existsSync(DIST_DIR) ? DIST_DIR : undefined,
  runtimeConfig: config,
});

const HOSTNAME =
  process.env.HOST?.trim() || (config.isProduction ? '0.0.0.0' : '127.0.0.1');

const server = Bun.serve({
  port: config.port,
  hostname: HOSTNAME,
  fetch: app.handleRequest,
});

console.log(`jobbees API server listening on http://${server.hostname}:${server.port}`);
