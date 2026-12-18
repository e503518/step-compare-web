const scope = new URL('./', import.meta.url);
export const cacheName = `step-compare:${scope.pathname}:v1`;
export const wasmURL = new URL('opencascade.wasm', scope).href;
