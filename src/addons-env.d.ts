/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** '1' mounts the addon dev host (src/addons-dev/AddonsDevHost.tsx) instead of App. */
  readonly VITE_ADDONS_DEV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
