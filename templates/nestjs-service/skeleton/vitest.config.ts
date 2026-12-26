import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC emits the decorator metadata NestJS dependency injection relies on.
  plugins: [swc.vite()],
  test: {
    include: ['test/**/*.test.ts'],
    env: {
      LOG_LEVEL: 'silent',
      OIDC_ISSUER_URL: 'https://keycloak.test/realms/anchor',
      OIDC_AUDIENCE: 'test-client',
    },
  },
});
