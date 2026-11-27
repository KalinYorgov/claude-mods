import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'file-tree',
  component: 'Pane',
  requestId: 'file-tree',
  props: { title: 'Files', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('read and edited files show in a tree under their folder', async ($, on) => {
  on('command.register', () => ({ value: { command: 'files' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('clock.now', () => ({ value: 5000 }))

  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/work/src/a.ts' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/src/b.ts', old_string: 'x', new_string: 'y' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^src\/$/ }))?.text).toBe('src/')
    expect((await ui.find({ type: 'Text', text: /a\.ts/ }))?.text).toBe('  · a.ts')
    expect((await ui.find({ type: 'Text', text: /b\.ts/ }))?.text).toBe('  M b.ts')
    await ui.unmount()
  }
})
