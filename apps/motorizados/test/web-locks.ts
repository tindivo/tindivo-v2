import { locks } from 'node:worker_threads'

/**
 * jsdom no trae `navigator.locks` y la cola sin conexión lo usa para que solo una pestaña la vacíe (`lib/flush-turn.ts`).
 * Se le pone el de Node (24.5 o posterior), que es una implementación completa, no un doble.
 */
if (typeof navigator !== 'undefined' && !navigator.locks && locks) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
}
