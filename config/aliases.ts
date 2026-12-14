import { resolve } from 'node:path'

/** Repository root; every build config lives one level below it in config/. */
export const root = resolve(import.meta.dirname, '..')

/** Import aliases shared by every Vite build and by Vitest. Keep in step with the tsconfig `paths`. */
export const alias = {
  '@shared': resolve(root, 'shared'),
  '@': resolve(root, 'src')
}
