import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CLIENT_FILE, render, SPEC_FILE, TYPES_FILE } from './document';

const at = (p: string): string => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const out = await render();
await writeFile(at(SPEC_FILE), out.spec);
await writeFile(at(TYPES_FILE), out.types);
await writeFile(at(CLIENT_FILE), out.client);
