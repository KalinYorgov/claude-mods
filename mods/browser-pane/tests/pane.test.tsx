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
    const stdout =
      e.argv[0] === 'mktemp'
        ? '/tmp/claude-browser-pane.test\n'
        : e.argv.includes('--dump-dom')
          ? '<html><title>Demo</title><a href="/about">About &amp; us</a><a href="https://x.dev/a"><span>X</span></a><a href="#top">Top</a></html>'
          : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const result = await $.tool.run({ tool: 'mcp__browser-pane__browser_preview', tool_use_id: 'u1', url: 'localhost:3000' })

  // The page's title and links stay in the pane: nothing of the page reaches the model.
  expect(result.result).toBe('Showing http://localhost:3000 in the browser pane (desktop).')
  expect(ran.some(argv => argv[0]?.includes('Brave Browser') && argv.includes('http://localhost:3000'))).toBe(true)

  expect(ran.some(argv => argv.some(a => a === '--screenshot=/tmp/claude-browser-pane.test/first-1.png'))).toBe(true)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Demo' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '1. About & us' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '2. X' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '3. Top' })).toBeUndefined()
  await ui.unmount()

  // Search words go to a search page; a link number follows that link.
  await $.command.run({ command: 'browse', args: 'claude code mods', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect(ran.some(argv => argv.includes('https://html.duckduckgo.com/html/?q=claude%20code%20mods'))).toBe(true)
  await $.command.run({ command: 'browse', args: '2', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect(ran.some(argv => argv.includes('https://x.dev/a'))).toBe(true)

  // Any other scheme never reaches the browser.
  const count = ran.length
  const refused = await $.tool.run({ tool: 'mcp__browser-pane__browser_preview', tool_use_id: 'u2', url: 'javascript:alert(1)' })
  expect(refused.deny).toContain('Only http, https and file')
  expect(ran.length).toBe(count)
})
