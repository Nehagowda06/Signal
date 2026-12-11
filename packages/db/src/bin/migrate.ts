import { parseMigratorConfig } from '@signal/shared';
import { assertSafeDb } from '../safe-db';
import { runMigrations } from '../migrate';

// Dev/test/staging migrate CLI. Refuses APP_ENV=production + non-allowlisted hosts (assertSafeDb).
const cfg = parseMigratorConfig(process.env);
assertSafeDb(cfg.migratorDatabaseUrl, { appEnv: cfg.appEnv, allowedHosts: cfg.dbAllowedHosts });
await runMigrations(cfg.migratorDatabaseUrl, { log: (m) => { console.log(m); } });
