import type { EngineInterface as Engine, Register, SessionRateLimit } from 'claude-code'

const LABEL: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }
const THRESHOLDS = [80, 95]

const clock = (iso?: string) => {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const hh = String(at.getHours()).padStart(2, '0')
  const mm = String(at.getMinutes()).padStart(2, '0')
  const days = Math.floor((at.getTime() - Date.now()) / 86400000)
  return days >= 1 ? ` resets in ${days}d` : ` resets ${hh}:${mm}`
}

// highest threshold already announced, per window and reset time
const announced = new Map<string, number>()

function show($: Engine, limits: readonly SessionRateLimit[]) {
  if (limits.length === 0) return
  const parts = limits.map(l => `${LABEL[l.kind] ?? l.kind} ${Math.round(l.percentUsed)}%${clock(l.resetsAt)}`)
  $.ui.status(parts.join(' · '))

  for (const l of limits) {
    const key = `${l.kind}@${l.resetsAt ?? ''}`
    const passed = THRESHOLDS.filter(t => l.percentUsed >= t).pop()
    if (passed !== undefined && (announced.get(key) ?? 0) < passed) {
      announced.set(key, passed)
      $.ui.toast(`${LABEL[l.kind] ?? l.kind} limit at ${Math.round(l.percentUsed)}%${clock(l.resetsAt)}`)
    }
  }
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const ran = await next(e)
    const { rateLimits } = await $.session.usage()
    show($, rateLimits)
    return ran
  })

  on('session.measure', async ($, e, next) => {
    show($, e.rateLimits)
    return next(e)
  })
}
