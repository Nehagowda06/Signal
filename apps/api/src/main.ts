import { assembleApi } from './assemble';

const { app, config, logger } = assembleApi();

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  const timer = setTimeout(() => {
    logger.error('shutdown timeout, forcing exit');
    process.exit(1);
  }, config.shutdownTimeoutMs);
  timer.unref();
  app.close().then(
    () => { process.exit(0); },
    (err: unknown) => {
      logger.error({ err }, 'shutdown failed');
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });

await app.listen({ host: config.host, port: config.port });
