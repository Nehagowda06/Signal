import { createMonitor } from '@signal-sdk/monitor';
import { createBot } from './bot.js';

const env = (name) => process.env[name];
export const bot = createBot(createMonitor({ getEnv: env, delivery: 'await' }), env);
