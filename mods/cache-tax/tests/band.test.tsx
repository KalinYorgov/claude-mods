import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'cache-tax',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 100, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

const cold = {
  warmAt: 1000, ttlMs: 3600000, tokens: 200000, model: 'claude-opus-5-5',
  now: 1000 + 2 * 3600000, keepWarm: 'auto', pings: 0,
}

test('a cold cache shows what the next message re-reads, as an estimate', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cache-2', value: cold }, version: 1 } }))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const line = await ui.find({ type: 'Text', text: /Cache cold/ })
    // 200k tokens * $4/MTok * 2 (1-hour write) = $1.60; warm read 200k * $0.20 = $0.04
    expect(line?.text).toContain('~200k tokens')
    expect(line?.text).toContain('~$1.60 vs ~$0.04 warm')
    expect(line?.text).toContain('estimate')
    await ui.unmount()
  }
})

test('a warm cache with time left shows nothing', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cache-2', value: { ...cold, now: 1000 + 60000 } }, version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Cache/ })).toBeUndefined()
  await ui.unmount()
})

test('Esc on the question holds the message back and puts it in the prompt', async ($, on) => {
  const filled: string[] = []
  let entered = false
  // A tiny store beneath the plugin, so its reads and versioned writes agree.
  let stored: { value: unknown; version: number } = { value: { shape: 'cache-2', value: cold }, version: 1 }
  on('state.get', () => ({ value: stored }))
  on('state.set', (_, e) => {
    stored = { value: e.value, version: stored.version + 1 }
    return { value: { isSet: true as const, version: stored.version } }
  })
  on('clock.now', () => ({ value: cold.now }))
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('dismissed')
  })
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('prompt.submit', (_, e) => {
    entered = true
    return { text: e.text }
  })

  const result = await $.prompt.submit({ text: 'hello again', wait: false, origin: { kind: 'composer' } })
  expect(entered).toBe(false)
  expect(result.drop).toContain('cold')
  expect(filled).toEqual(['hello again'])
})

test('each main request records its cache lifetime and size', async ($, on) => {
  let stored: { value: unknown; version: number } = { value: undefined, version: 0 }
  on('state.get', () => ({ value: stored }))
  on('state.set', (_, e) => {
    stored = { value: e.value, version: stored.version + 1 }
    return { value: { isSet: true as const, version: stored.version } }
  })
  on('clock.now', () => ({ value: 7000 }))
  const usage = {
    input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 150000, cache_creation_input_tokens: 2000,
    ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0, model: 'claude-sonnet-5-5',
  }
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: 'hi', toolUses: [], stopReason: 'end_turn' as const, usage }
  })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-sonnet-5-5', messageCount: 3 })
  for await (const _chunk of stream) { /* drain */ }

  const kept = (stored.value as { value: { warmAt: number; ttlMs: number; tokens: number; model: string } }).value
  expect(kept).toMatchObject({ warmAt: 7000, ttlMs: 300000, tokens: 152010, model: 'claude-sonnet-5-5' })
})
