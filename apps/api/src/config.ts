import { parseConfig, type Config } from '@signal/shared';

/** Only reader of process.env for this app. Fails fast on invalid config. */
export function loadConfig(): Config {
  return parseConfig(process.env);
}
