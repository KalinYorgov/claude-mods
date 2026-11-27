import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'cache-tax',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 100, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

const cold = {
  warmAt: 1000, ttlMs: 3600000, tokens: 200000, model: 'claude-opus-5-5',
  now: 1000 + 2 * 3600000, isKeepWarm: true, pings: 0,
}

test('a cold cache shows what the next message re-reads, as an estimate', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'cache-1', value: cold }, version: 1 } }))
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
  on('state.get', () => ({ value: { value: { shape: 'cache-1', value: { ...cold, now: 1000 + 60000 } }, version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Cache/ })).toBeUndefined()
  await ui.unmount()
})
