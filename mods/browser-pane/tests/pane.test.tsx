import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'browser-pane',
  component: 'Pane',
  requestId: 'browser',
  props: { title: 'Browser', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

test('the tool renders the page with the first browser it finds', async ($, on) => {
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'browse' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__browser-pane__browser_preview' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '25', machine: 'arm64', packageManagers: [], runtimes: [] } }))
  on('fs.exists', (_, e) => ({ value: String(e.path).includes('Brave') }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const stdout = e.argv[0] === 'mktemp' ? '/tmp/claude-browser-pane.test\n' : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const result = await $.tool.run({ tool: 'mcp__browser-pane__browser_preview', tool_use_id: 'u1', url: 'localhost:3000' })

  expect(result.result).toBe('Showing http://localhost:3000 in the browser pane (desktop).')
  expect(ran.some(argv => argv[0]?.includes('Brave Browser') && argv.includes('http://localhost:3000'))).toBe(true)

  expect(ran.some(argv => argv.some(a => a === '--screenshot=/tmp/claude-browser-pane.test/full-1.png'))).toBe(true)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()

  // Any other scheme never reaches the browser.
  const count = ran.length
  const refused = await $.tool.run({ tool: 'mcp__browser-pane__browser_preview', tool_use_id: 'u2', url: 'javascript:alert(1)' })
  expect(refused.deny).toContain('Only http, https and file')
  expect(ran.length).toBe(count)
})
