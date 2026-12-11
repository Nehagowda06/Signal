import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Dashboard tests (node, no DOM): server-side rendering is enough to prove how untrusted strings reach the page.
export default defineConfig({ plugins: [react()], test: { include: ['web-test/**/*.test.{js,jsx}'] } });
