// Import path 1: pinned npm: specifier.
import { createMonitor } from 'npm:@signal-sdk/monitor@0.1.0';
import { proofHandler } from '../_shared/proof-handler.ts';

Deno.serve(proofHandler(createMonitor));
