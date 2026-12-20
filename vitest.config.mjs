import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc', environment: 'dev' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            GEMINI_API_KEY: 'test-key',
            HASH_SECRET: 'test-hash-secret-0123456789abcdef',
            TURNSTILE_SECRET: 'test-turnstile-secret',
            SHOP_IMAGE_SEARCH: 'on',
          },
        },
      }),
    ],
    test: {
      include: ['test/worker/**/*.test.js'],
      setupFiles: ['./test/worker/setup.js'],
    },
  };
});
