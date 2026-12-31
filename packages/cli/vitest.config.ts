import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
    // a test never reads this person's own hook settings and never runs a hook command it did not hand in.
    // init reads the GitHub login to write the roles section. A test never asks gh, which would call the network.
    env: { POLICYASCODE_GITHUB_USER: 'test-user', POLICYASCODE_HOOK_HOME: 'test/fixtures/no-home', POLICYASCODE_NO_HOOK_RUN: '1' },
  },
});
