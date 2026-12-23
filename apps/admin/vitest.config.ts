import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** El alias `@/` y el JSX automático, igual que en `apps/negocios/vitest.config.ts` (allí está el porqué). */
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': resolve(__dirname, './') } },
})
