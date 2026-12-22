/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Address of the game server, for pages that are hosted somewhere else. */
  readonly VITE_BACKEND_URL?: string;
}
