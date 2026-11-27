export type Todo = { id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }

export type TurnInfo = { isRunning: boolean; startedAt: number; tools: number }

export type AgentRow = {
  id: string
  type: string
  title: string
  model: string
  status: string
  startedAt: number
  tokens: number
  costUsd?: number
}

export type Snapshot = { now: number; agents: AgentRow[] }

declare module 'claude-code' {
  interface PluginState {
    'savvy-progress': {
      todos: Shaped<Todo[]>
      turn: Shaped<TurnInfo>
      snapshot: Shaped<Snapshot>
    }
  }
}
