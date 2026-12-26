import { createMonitor } from '@signal-sdk/monitor';
import { createShop } from './shop.js';

const env = (name) => process.env[name];
export const shop = createShop(createMonitor({ getEnv: env, delivery: 'await' }), env);
