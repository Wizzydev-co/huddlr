/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the API lives. Leave unset when it's on the same origin as the app (dev proxy, or the server serves the app). */
  readonly VITE_API_URL?: string;
  /** Where Socket.IO connects. Defaults to VITE_API_URL. Set it when the API is proxied but sockets go direct. */
  readonly VITE_SOCKET_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
