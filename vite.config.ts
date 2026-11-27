/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // CLAY_CELL=1 runs the clay tool tests on the app's 1 mm cells: 8 times the samples
    testTimeout: process.env.CLAY_CELL ? 240_000 : 30_000,
  },
});
