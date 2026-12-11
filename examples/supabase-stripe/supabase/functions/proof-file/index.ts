// Import path 2: single file copied next to the function, for builders that cannot add packages.
// signal-sdk.js is the built `@signal-sdk/monitor/single-file` output (generated, not committed).
import { createMonitor } from './signal-sdk.js';
import { proofHandler } from '../_shared/proof-handler.ts';

Deno.serve(proofHandler(createMonitor));
