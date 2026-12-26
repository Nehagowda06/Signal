// Workflow A demo as a Supabase Edge Function. Public on purpose (verify_jwt = false): it only makes demo events.
// Secrets to set: SIGNAL_API_KEY (a test key) and SIGNAL_INGEST_URL.
import { createMonitor } from 'npm:@signal-sdk/monitor@0.2.0';
import { createShop } from './shop.js';

const env = (name: string): string | undefined => Deno.env.get(name);
// 'await': the demo page says at once whether Signal received the event.
const monitor = createMonitor({ getEnv: env, delivery: 'await' });

Deno.serve(createShop(monitor, env));
