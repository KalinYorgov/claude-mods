import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { FileStatus, Root, TouchedFile } from '../types'

const PANE = 'file-tree'
const TITLE = 'Files'
const MAX_FILES = 300

const files = atom({ plugin: 'file-tree', key: 'files' } as const, [] as TouchedFile[], { shape: 'files-1' })
const root = atom({ plugin: 'file-tree', key: 'root' } as const, { cwd: '', repo: '' } as Root)

// What each state looks like in the tree.
const LOOK: Record<FileStatus, { mark: string; color?: string; dim?: boolean; bold?: boolean }> = {
  reading: { mark: '◌', color: 'cyan', bold: true },
  editing: { mark: '◍', color: 'yellow', bold: true },
  read: { mark: '·', dim: true },
  edited: { mark: 'M', color: 'yellow' },
  committed: { mark: '✓', color: 'green' },
}

function pathOf(e: { tool: string } & Record<string, unknown>): string | undefined {
  const p = e.tool === 'NotebookEdit' ? e['notebook_path'] : e['file_path']
  return typeof p === 'string' && p.startsWith('/') ? p : undefined
}

async function mark($: Engine, path: string, status: FileStatus) {
  const at = await $.clock.now()
  await update($, files, list => {
    const old = list.find(f => f.path === path)
    // Reading a file never downgrades one Claude has edited.
    const isEdit = status === 'editing' || status === 'edited'
    const kept =
      old !== undefined && !isEdit && (old.status === 'edited' || old.status === 'committed')
        ? old.status
        : status
    const edits = (old?.edits ?? 0) + (status === 'edited' ? 1 : 0)
    const next = { path, status: kept, at, edits }
    return [...list.filter(f => f.path !== path), next].slice(-MAX_FILES)
  })
}

// Edited files that git no longer lists as changed have been committed.
async function settleCommits($: Engine) {
  const { repo } = await read($, root)
  if (repo === '') return
  const edited = (await read($, files)).filter(f => f.status === 'edited' && f.path.startsWith(`${repo}/`))
  if (edited.length === 0) return
  // --ignored: an edited file git ignores is never "committed".
  const ran = await $.process.run(
    ['git', '-C', repo, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignored', '--', ...edited.map(f => f.path)],
    { timeoutMs: 10000 },
  )
  if (ran.exitCode !== 0) return
  const dirty = new Set(
    ran.stdout
      .split('\0')
      .filter(entry => entry.length > 3)
      .map(entry => `${repo}/${entry.slice(3)}`),
  )
  await update($, files, now =>
    now.map(f =>
      f.status === 'edited' && f.path.startsWith(`${repo}/`) && !dirty.has(f.path)
        ? { ...f, status: 'committed' as const }
        : f,
    ),
  )
}

type Line = { key: string; depth: number; name: string; file?: TouchedFile }

// Sorted paths become indented directory and file rows.
function treeLines(list: readonly TouchedFile[], cwd: string): Line[] {
  const rel = (p: string) => (cwd !== '' && p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p)
  const sorted = [...list].sort((a, b) => rel(a.path).localeCompare(rel(b.path)))
  const lines: Line[] = []
  let prev: string[] = []
  for (const f of sorted) {
    const parts = rel(f.path).split('/').filter(Boolean)
    const name = parts.pop() ?? f.path
    let same = 0
    while (same < parts.length && same < prev.length && parts[same] === prev[same]) same += 1
    for (let i = same; i < parts.length; i += 1) {
      lines.push({ key: `d:${parts.slice(0, i + 1).join('/')}`, depth: i, name: `${parts[i]}/` })
    }
    lines.push({ key: `f:${f.path}`, depth: parts.length, name, file: f })
    prev = parts
  }
  return lines
}

export const register: Register = on => {
  let hasOpened = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'files',
      description: 'Show the files Claude read, edited and committed this session: /files [clear]',
    })
    const top = await $.process.run(['git', '-C', e.cwd, 'rev-parse', '--show-toplevel'], { timeoutMs: 5000 })
    const repo = top.exitCode === 0 ? top.stdout.trim() : ''
    await update($, root, () => ({ cwd: e.cwd, repo }))
    return next(e)
  })

  on('command.run', { command: 'files' }, async ($, e) => {
    if (e.args.trim() === 'clear') {
      await update($, files, () => [])
      return { text: 'File tree cleared.' }
    }
    await settleCommits($)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'File tree opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const isRead = e.tool === 'Read'
    const isEdit = e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit'
    const path = isRead || isEdit ? pathOf(e as { tool: string } & Record<string, unknown>) : undefined

    if (path === undefined) {
      const ran = await next(e)
      if (e.tool === 'Bash' && /\bgit\b[^|;&]*\bcommit\b/.test(e.command)) await settleCommits($)
      return ran
    }

    const before = (await read($, files)).find(f => f.path === path)
    await mark($, path, isEdit ? 'editing' : 'reading')
    if (!hasOpened) {
      hasOpened = true
      void $.ui.open({ id: PANE, title: TITLE })
    }

    const ran = await next(e)
    const hasFailed = ran.deny !== undefined || ran.isError === true

    if (hasFailed) {
      await update($, files, list =>
        before === undefined ? list.filter(f => f.path !== path) : list.map(f => (f.path === path ? before : f)),
      )
    } else {
      await mark($, path, isEdit ? 'edited' : 'read')
    }
    return ran
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await settleCommits($)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = await read($, files)
    const { cwd } = await read($, root)
    const width = Math.max(16, e.props.bodyColumns)

    if (list.length === 0) {
      return <Text dimColor>No files touched yet. They appear here as Claude reads and edits them.</Text>
    }

    const count = (s: FileStatus) => list.filter(f => f.status === s).length
    const busy = count('reading') + count('editing')

    return (
      <Box flexDirection="column">
        <Text dimColor>
          {count('read')} read · <Text color="yellow">{count('edited')} edited</Text> ·{' '}
          <Text color="green">{count('committed')} committed</Text>
          {busy > 0 ? ` · ${busy} in use` : ''}
        </Text>
        {treeLines(list, cwd).map(line => {
          const indent = '  '.repeat(line.depth)
          const room = Math.max(4, width - indent.length - 3)
          const name = line.name.length > room ? `${line.name.slice(0, room - 1)}…` : line.name
          if (line.file === undefined) {
            return (
              <Text key={line.key} dimColor>
                {indent}
                {name}
              </Text>
            )
          }
          const look = LOOK[line.file.status]
          return (
            <Text key={line.key} {...(look.color ? { color: look.color } : {})} dimColor={look.dim ?? false} bold={look.bold ?? false}>
              {indent}
              {look.mark} {name}
            </Text>
          )
        })}
      </Box>
    )
  })
}
