import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
    // init reads the GitHub login to write the roles section. A test never asks gh, which would call the network.
    env: { POLICYASCODE_GITHUB_USER: 'test-user' },
  },
});
