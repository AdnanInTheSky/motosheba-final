import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';

export default defineConfig({
  site: process.env.SITE_URL || process.env.APP_URL || 'https://www.motosheba.com',
  output: 'server',
  adapter: vercel(),
  trailingSlash: 'never',
  security: {
    checkOrigin: false,
  },
});
