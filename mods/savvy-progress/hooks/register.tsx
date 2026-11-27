import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface as Engine, Register } from 'claude-code'

import type { AgentRow, Snapshot, Todo, TurnInfo } from '../types'

const PANE = 'savvy-agents'
const TITLE = 'Agents'

const todos = atom({ plugin: 'savvy-progress', key: 'todos' } as const, [] as Todo[], { shape: 'todos-1' })
const turn = atom(
  { plugin: 'savvy-progress', key: 'turn' } as const,
  { isRunning: false, startedAt: 0, tools: 0 } as TurnInfo,
  { shape: 'turn-1' },
)
const snapshot = atom(
  { plugin: 'savvy-progress', key: 'snapshot' } as const,
  { now: 0, agents: [] } as Snapshot,
  { shape: 'snapshot-1' },
)

const LIVE = new Set(['pending', 'running', 'waiting'])

// One small mascot per kind of helper. Edit freely: this is the fun part.
const MASCOTS: Record<string, string> = {
  Explore: '🔍',
  Plan: '📐',
  'general-purpose': '🦀',
  'claude-code-guide': '📖',
}
const mascot = (type: string) => MASCOTS[type] ?? (type.includes('review') ? '🧐' : '🦀')

const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d{8}$/, '')

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

const kTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n))

const usd = (n: number) => (n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`)

const toRow = (a: AgentInfo): AgentRow => ({
  id: a.id,
  type: a.type,
  title: (a.description || a.label).split('\n')[0] ?? '',
  model: a.model ?? '',
  status: a.status,
  startedAt: a.startTime,
  tokens: a.tokenCount,
  ...(a.cost !== undefined ? { costUsd: a.cost.usd } : {}),
})

async function refresh($: Engine) {
  const now = await $.clock.now()
  const agents = (await $.agent.list()).filter(a => a.kind === 'local_agent').map(toRow)
  await update($, snapshot, () => ({ now, agents: agents.slice(-50) }))
  return agents
}

export const register: Register = on => {
  let hasOpenedPane = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agents-panel',
      description: 'Show the live subagent panel (model, tokens, estimated cost)',
    })

    // Tick once a second while there is something live to show; idle otherwise.
    $.clock.every(1000, () => {
      void (async () => {
        const t = await read($, turn)
        const before = (await read($, snapshot)).agents
        if (!t.isRunning && !before.some(a => LIVE.has(a.status))) return
        const agents = await refresh($)
        const live = agents.filter(a => LIVE.has(a.status)).length
        if (live > 0 && !hasOpenedPane) {
          hasOpenedPane = true
          void $.ui.open({ id: PANE, title: TITLE })
        }
      })()
    })

    return next(e)
  })

  on('command.run', { command: 'agents-panel' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'Agents panel opened.' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await update($, turn, () => ({ isRunning: true, startedAt: now, tools: 0 }))
      await update($, snapshot, s => ({ ...s, now }))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, turn, t => ({ ...t, isRunning: false }))
      // A finished list is old news by the next prompt.
      await update($, todos, list => (list.every(t => t.status === 'completed') ? [] : list))
      await refresh($)
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    await update($, turn, t => ({ ...t, tools: t.tools + 1 }))

    if (e.tool === 'TodoWrite') {
      const list: Todo[] = e.todos.map((t, i) => ({
        id: String(i),
        title: t.status === 'in_progress' ? t.activeForm : t.content,
        status: t.status,
      }))
      await update($, todos, () => list)
      return next(e)
    }

    if (e.tool === 'TaskCreate') {
      const ran = await next(e)
      const task = (ran.result as { task?: { id: string } } | undefined)?.task
      if (task !== undefined) {
        await update($, todos, list => [
          ...list,
          { id: task.id, title: e.activeForm ?? e.subject, status: 'pending' as const },
        ])
      }
      return ran
    }

    if (e.tool === 'TaskUpdate') {
      const ran = await next(e)
      if (ran.deny === undefined && !ran.isError) {
        await update($, todos, list =>
          e.status === 'deleted'
            ? list.filter(t => t.id !== e.taskId)
            : list.map(t =>
                t.id === e.taskId
                  ? { ...t, status: e.status === undefined || e.status === 'deleted' ? t.status : e.status, title: e.subject ?? t.title }
                  : t,
              ),
        )
      }
      return ran
    }

    return next(e)
  })

  // The band: one progress row above the prompt while Claude works.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const t = await read($, turn)
    if (e.props.hasSurvey || !t.isRunning) return next(e)

    const { Box, Progress, Text } = $.ui.resolve(e)
    const list = await read($, todos)
    const { now, agents } = await read($, snapshot)
    const live = agents.filter(a => LIVE.has(a.status) && a.startedAt >= t.startedAt - 1000)
    const elapsed = clock(Math.max(0, now - t.startedAt))
    const done = list.filter(x => x.status === 'completed').length
    const current = list.find(x => x.status === 'in_progress')
    const agentCost = live.reduce((sum, a) => sum + (a.costUsd ?? 0), 0)
    const tail =
      live.length > 0
        ? ` · ${live.length} agent${live.length === 1 ? '' : 's'}${agentCost > 0 ? ` ~${usd(agentCost)} est.` : ''}`
        : ''

    return (
      <Box flexDirection="column">
        {list.length > 0 ? (
          <Progress
            label={current?.title ?? 'Working'}
            value={done}
            max={list.length}
            valueText={`${done}/${list.length} · ${elapsed}${tail}`}
          />
        ) : (
          <Progress label="Working" valueText={`${elapsed} · ${t.tools} tool calls${tail}`} />
        )}
        {live.length > 0 && e.props.maxRows > 1 && (
          <Text dimColor>
            {live
              .slice(0, 4)
              .map(a => `${mascot(a.type)} ${a.title.slice(0, 24)}`)
              .join('  ')}
            {live.length > 4 ? `  +${live.length - 4}` : ''}
          </Text>
        )}
      </Box>
    )
  })

  // The panel: every subagent of the session, newest first.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Progress, Text } = $.ui.resolve(e)
    const { now, agents } = await read($, snapshot)
    const width = e.props.bodyColumns

    if (agents.length === 0) {
      return (
        <Box flexDirection="column">
          <Text dimColor>No subagents yet this session.</Text>
          <Text dimColor>They show here as Claude spawns them.</Text>
        </Box>
      )
    }

    const total = agents.reduce((sum, a) => sum + (a.costUsd ?? 0), 0)
    const room = Math.max(1, Math.floor(((e.viewport?.rows ?? 30) - 4) / 3))
    const shown = [...agents].reverse().slice(0, room)

    return (
      <Box flexDirection="column">
        <Text dimColor>
          {agents.filter(a => LIVE.has(a.status)).length} running · {agents.length} total
          {total > 0 ? ` · ~${usd(total)} (estimate)` : ''}
        </Text>
        {shown.map(a => {
          const isLive = LIVE.has(a.status)
          const meta = [
            shortModel(a.model),
            `${kTokens(a.tokens)} tok`,
            a.costUsd !== undefined ? `~${usd(a.costUsd)}` : '',
            isLive ? clock(now - a.startedAt) : '',
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <Box key={a.id} flexDirection="column" marginTop={1}>
              <Text bold={isLive} dimColor={!isLive}>
                {mascot(a.type)} {a.title.slice(0, Math.max(10, width - 4))}
              </Text>
              {isLive ? (
                <Progress label={a.type} valueText={meta} />
              ) : (
                <Text dimColor>
                  {a.status === 'completed' ? '✓' : '✗'} {a.type} · {meta}
                </Text>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })
}
