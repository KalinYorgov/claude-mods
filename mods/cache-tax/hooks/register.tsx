import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { CacheState } from '../types'

const FIVE_MIN = 5 * 60 * 1000
const ONE_HOUR = 60 * 60 * 1000
// Ping this long before the entry expires.
const PING_LEAD_MS: Record<number, number> = { [FIVE_MIN]: 60 * 1000, [ONE_HOUR]: 5 * 60 * 1000 }
// Stop pinging after this long with no real turn, so a forgotten session
// does not spend the weekly limit all night.
const MAX_IDLE_MS = 4 * 60 * 60 * 1000
// Below this a cold message is cheap: no question asked.
const ASK_ABOVE_TOKENS = 20000
// Show the band this long before the cache goes cold.
const BAND_LEAD_MS = 10 * 60 * 1000

const PING =
  'Keep-alive ping from the cache-tax mod: reply with exactly "ok". No tools, no thinking, nothing else.'

const cache = atom(
  { plugin: 'cache-tax', key: 'cache' } as const,
  { warmAt: 0, ttlMs: ONE_HOUR, tokens: 0, model: '', now: 0, keepWarm: 'auto', pings: 0 } as CacheState,
  { shape: 'cache-2' },
)

// Anthropic API list prices, $ per million input tokens, and the cache read
// price where it is not the usual 0.1x. Cache writes cost 1.25x input for the
// 5-minute lifetime and 2x for the 1-hour one. An estimate only: on a Claude
// plan a cold message costs usage limits, not dollars.
const PRICES: [RegExp, number, number?][] = [
  [/(fable|mythos)-5-2/, 8, 0.2],
  [/(fable|mythos)-5(-1)?\b/, 10, 0.25],
  [/opus-5-5/, 4, 0.2],
  [/opus/, 5],
  [/sonnet-5-5/, 2, 0.1],
  [/sonnet-5/, 2],
  [/sonnet/, 3],
  [/haiku-5-5/, 0.1],
  [/haiku/, 1],
]

function estimate(s: CacheState) {
  const row = PRICES.find(([re]) => re.test(s.model))
  if (row === undefined) return undefined
  const [, input, readPrice] = row
  const writeX = s.ttlMs === ONE_HOUR ? 2 : 1.25
  return {
    cold: (s.tokens * input * writeX) / 1e6,
    warm: (s.tokens * (readPrice ?? input * 0.1)) / 1e6,
  }
}

const usd = (n: number) => (n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)
const kTok = (n: number) => `${Math.round(n / 1000)}k tokens`
const mins = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

// auto: ping a 1-hour cache (a Claude plan: a few pings an idle afternoon),
// never a 5-minute one (an API key: a full-context read every few minutes).
const pings = (s: CacheState) => s.keepWarm === 'on' || (s.keepWarm === 'auto' && s.ttlMs === ONE_HOUR)

const isCold = (s: CacheState) => s.warmAt > 0 && s.now - s.warmAt >= s.ttlMs

function costLine(s: CacheState) {
  const est = estimate(s)
  const money = est ? ` (~${usd(est.cold)} vs ~${usd(est.warm)} warm, API list price, estimate)` : ''
  return `re-reads ~${kTok(s.tokens)}${money}`
}

let isBusy = false
let isPinging = false
let lastTurn = 0

async function tick($: Engine) {
  const now = await $.clock.now()
  const s = await update($, cache, c => ({ ...c, now }))
  if (s.warmAt === 0 || isBusy || isPinging) return

  const age = now - s.warmAt
  if (age >= s.ttlMs) {
    $.ui.status('cache: cold')
    return
  }
  const lead = PING_LEAD_MS[s.ttlMs] ?? 60 * 1000
  const shouldPing = pings(s) && age >= s.ttlMs - lead && now - lastTurn < MAX_IDLE_MS
  if (!shouldPing) {
    $.ui.status(`cache: warm, ${mins(s.ttlMs - age)} left${pings(s) ? ' · keepwarm' : ''}`)
    return
  }

  isPinging = true
  try {
    const startedAt = await $.clock.now()
    // No `effort` here: a fork at another level than the main thread's can write
    // a cache entry of its own instead of refreshing the main one.
    const reply = await $.model.fork({ prompt: PING })
    const hit =
      reply.isAnswered &&
      reply.usage.cache_read_input_tokens >= s.tokens * 0.8 &&
      reply.usage.cache_creation_input_tokens < s.tokens * 0.2
    if (hit) {
      const p = await update($, cache, c => ({ ...c, warmAt: startedAt, pings: c.pings + 1 }))
      $.ui.status(`cache: kept warm (${p.pings} ping${p.pings === 1 ? '' : 's'})`)
    } else {
      // A ping that missed the cache warms nothing; stop rather than pay again.
      await update($, cache, c => ({ ...c, keepWarm: 'off' as const }))
      const why = reply.isAnswered ? 'the ping missed the cache' : reply.reason
      $.ui.toast(`cache-tax: keepwarm paused (${why}). /keepwarm on to retry.`)
    }
  } finally {
    isPinging = false
  }
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'keepwarm',
      description: 'Keep the prompt cache warm while idle: /keepwarm [on|off|auto|status]',
    })
    $.clock.every(30 * 1000, () => void tick($))
    return next(e)
  })

  // Every main-thread request: when it started, how long its cache entry
  // lives, and how big the prefix a cold message would re-read is.
  on('turn.step', async function* ($, e, next) {
    const startedAt = await $.clock.now()
    const result = yield* next(e)
    const u = result.usage
    if (e.agentId === undefined && u !== null) {
      const tokens = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
      const ttl =
        (u.ephemeral_1h_input_tokens ?? 0) > 0
          ? ONE_HOUR
          : (u.ephemeral_5m_input_tokens ?? 0) > 0
            ? FIVE_MIN
            : undefined
      await update($, cache, c => ({
        ...c,
        warmAt: startedAt,
        now: startedAt,
        tokens,
        model: u.model,
        ttlMs: ttl ?? c.ttlMs,
      }))
    }
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) isBusy = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      isBusy = false
      lastTurn = await $.clock.now()
      await update($, cache, c => ({ ...c, pings: 0 }))
    }
    return next(e)
  })

  // The tax collector: ask before a message re-reads a cold conversation.
  on('prompt.submit', async ($, e, next) => {
    const isOwnIdlePrompt =
      e.command === undefined && e.isMeta === undefined && e.turnId === undefined && e.origin.kind === 'composer'
    if (!isOwnIdlePrompt || isBusy) return next(e)

    const now = await $.clock.now()
    const s = await update($, cache, c => ({ ...c, now }))
    if (!isCold(s) || s.tokens < ASK_ABOVE_TOKENS) return next(e)

    let answer: string
    try {
      answer = await $.ui.ask(
        `Prompt cache went cold ${mins(now - s.warmAt - s.ttlMs)} ago. This message ${costLine(s)}. Send it?`,
        { header: 'Cache tax', options: ['Send it', 'Not now'] },
      )
    } catch {
      answer = 'Not now' // Esc: hold it back rather than spend
    }
    if (answer === 'Not now') {
      void $.prompt.fill({ text: e.text, mode: 'replace' })
      return { drop: 'Held back: the prompt cache is cold. Your text is back in the prompt.' }
    }
    return next(e)
  })

  // The band: only when the cache is about to go cold, or has.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.isWorking) return next(e)
    const s = await read($, cache)
    if (s.warmAt === 0 || s.tokens < ASK_ABOVE_TOKENS) return next(e)
    const left = s.ttlMs - (s.now - s.warmAt)
    if (left > BAND_LEAD_MS) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    return left <= 0 ? (
      <Box>
        <Text color="yellow">Cache cold: your next message {costLine(s)}. </Text>
      </Box>
    ) : (
      <Box>
        <Text dimColor>Cache goes cold in {mins(left)}. </Text>
        {!pings(s) && (
          <Button key="keepwarm" label="Keep warm" onPress={() => update($, cache, c => ({ ...c, keepWarm: 'on' as const }))} />
        )}
      </Box>
    )
  })

  on('command.run', { command: 'keepwarm' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const now = await $.clock.now()
    const s = await update($, cache, c => ({
      ...c,
      now,
      keepWarm: arg === 'on' || arg === 'off' || arg === 'auto' ? arg : arg === '' ? (pings(c) ? ('off' as const) : ('on' as const)) : c.keepWarm,
    }))
    const state =
      s.warmAt === 0 ? 'nothing cached yet' : isCold(s) ? 'cold' : `warm, ${mins(s.ttlMs - (now - s.warmAt))} left`
    return {
      text:
        `keepwarm is ${s.keepWarm}${s.keepWarm === 'auto' ? ` (auto pings only a 1-hour cache: ${pings(s) ? 'pinging' : 'not pinging'})` : ''}. Cache: ${state} ` +
        `(${s.ttlMs === ONE_HOUR ? '1-hour' : '5-minute'} lifetime). Pings since your last turn: ${s.pings}. ` +
        `Pings stop after ${MAX_IDLE_MS / ONE_HOUR}h idle.` +
        (s.warmAt > 0 ? ` A cold message ${costLine(s)}.` : ''),
    }
  })
}
