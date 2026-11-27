export type CacheState = {
  /** When the last main-thread request that read or wrote the cache started; 0 before any. */
  warmAt: number
  /** How long that cache entry lives, in ms (5 minutes or 1 hour). */
  ttlMs: number
  /** Input tokens of that request: what a cold message re-reads. */
  tokens: number
  model: string
  now: number
  isKeepWarm: boolean
  pings: number
}

declare module 'claude-code' {
  interface PluginState {
    'cache-tax': { cache: Shaped<CacheState> }
  }
}
