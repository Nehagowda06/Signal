import { parseMonitorWorkerConfig, parseWorkerConfig, type MonitorWorkerConfig, type WorkerConfig } from '@signal/shared';

/** Only reader of process.env for this app. Fails fast on invalid config. */
export function loadWorkerConfig(): WorkerConfig {
  return parseWorkerConfig(process.env);
}

/** Monitor process (separate binary): same rule, own schema. */
export function loadMonitorWorkerConfig(): MonitorWorkerConfig {
  return parseMonitorWorkerConfig(process.env);
}
