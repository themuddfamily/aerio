/// <reference types="vite/client" />

import type { AerioDesktopApi } from '@shared/types/types'

declare global {
  interface Window {
    aerio: AerioDesktopApi
  }
}

export {}
