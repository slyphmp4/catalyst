import { create } from 'zustand'
import type { ServerRecord, ServerRuntimeStatus, ServerStatusUpdate, ServerStats } from '@shared/types'

export interface ServerEvent {
  serverId: string
  serverName: string
  status: ServerRuntimeStatus
  at: number
}

let refreshRequest = 0
let statusRevision = 0
const statusRevisions = new Map<string, number>()

interface ServerStore {
  servers: ServerRecord[]
  loaded: boolean
  /** Live runtime stats per server id (TPS, memory, players) */
  stats: Record<string, ServerStats>
  /** Real status-change events observed this session, newest first */
  events: ServerEvent[]
  refresh: () => Promise<void>
  applyStatus: (update: ServerStatusUpdate) => void
  applyStats: (stats: ServerStats) => void
  removeServer: (id: string) => void
  startServer: (id: string) => Promise<void>
  stopServer: (id: string) => Promise<void>
  restartServer: (id: string) => Promise<void>
}

export const useServerStore = create<ServerStore>((set) => ({
  servers: [],
  loaded: false,
  stats: {},
  events: [],

  refresh: async () => {
    // A focus refresh can resolve after a newer network change or deletion.
    const request = ++refreshRequest
    const revision = statusRevision
    try {
      const servers = (await window.context?.getServers?.()) ?? []
      if (request !== refreshRequest) return
      set((state) => {
        const previous = new Map(state.servers.map(server => [server.id, server]))
        const current = servers.map(server => {
          const local = previous.get(server.id)
          const next = local && (statusRevisions.get(server.id) ?? 0) > revision
            ? { ...server, status: local.status, players: local.players }
            : server
          const stats = state.stats[server.id]
          return next.status === 'Online' && stats && stats.playersKnown !== false
            ? { ...next, players: `${stats.playerCount}/${stats.maxPlayers}` }
            : next
        })
        return { servers: current, loaded: true }
      })
    } catch {
      if (request === refreshRequest) set({ loaded: true })
    }
  },

  applyStatus: (update) => {
    statusRevisions.set(update.serverId, ++statusRevision)
    set((state) => {
      const target = state.servers.find((server) => server.id === update.serverId)
      if (!target) return state
      const statusChanged = target.status !== update.status
      const clearStats = update.status === 'Offline' || update.status === 'Stopping'
      if (!statusChanged && (update.players ?? target.players) === target.players &&
          !(clearStats && state.stats[update.serverId])) return state

      return {
        servers: state.servers.map((server) =>
          server.id === update.serverId
            ? { ...server, status: update.status, players: update.players ?? server.players }
            : server
        ),
        stats: clearStats
          ? Object.fromEntries(Object.entries(state.stats).filter(([serverId]) => serverId !== update.serverId))
          : state.stats,
        events: statusChanged
          ? [
              { serverId: update.serverId, serverName: target.name, status: update.status, at: Date.now() },
              ...state.events,
            ].slice(0, 20)
          : state.events,
      }
    })
  },

  applyStats: (stats) =>
    set((state) => {
      const server = state.servers.find(s => s.id === stats.serverId)
      if (server?.status === 'Offline' || server?.status === 'Stopping' || (!server && state.loaded)) return state
      // TPS and memory are consumed separately. Only player changes affect the list.
      const players = `${stats.playerCount}/${stats.maxPlayers}`
      const updatePlayers = server?.status === 'Online' && stats.playersKnown !== false && server.players !== players
      return {
        stats: { ...state.stats, [stats.serverId]: stats },
        servers: updatePlayers
          ? state.servers.map(item => item === server ? { ...item, players } : item)
          : state.servers,
      }
    }),

  removeServer: (id) => {
    ++refreshRequest
    statusRevisions.delete(id)
    set((state) => ({
      servers: state.servers.filter((server) => server.id !== id),
      stats: Object.fromEntries(Object.entries(state.stats).filter(([serverId]) => serverId !== id)),
    }))
  },

  startServer: async (id) => {
    useServerStore.getState().applyStatus({ serverId: id, status: 'Starting' })
    const result = await window.context.startServer(id)
    if (!result?.success) {
      useServerStore.getState().applyStatus({ serverId: id, status: 'Offline' })
    }
  },

  stopServer: async (id) => {
    useServerStore.getState().applyStatus({ serverId: id, status: 'Stopping' })
    const result = await window.context.stopServer(id)
    if (result?.success) {
      const current = useServerStore.getState().servers.find((server) => server.id === id)
      const capacity = /^\d+\s*\/\s*(\d+)$/.exec(current?.players || "")?.[1] || "20"
      useServerStore.getState().applyStatus({ serverId: id, status: 'Offline', players: `0/${capacity}` })
    } else {
      useServerStore.getState().refresh()
    }
  },

  restartServer: async (id) => {
    await window.context.restartServer(id)
  },
}))

let syncStarted = false

/**
 * Starts the global server sync exactly once per renderer session:
 * initial fetch, live status / stats subscriptions and refresh on focus.
 */
export function startServerSync() {
  if (syncStarted) return
  syncStarted = true

  // No preload bridge (e.g. renderer opened outside Electron) — show empty states
  if (!window.context) {
    useServerStore.setState({ loaded: true })
    return
  }

  const { refresh } = useServerStore.getState()
  refresh()

  window.context.onServerStatus((update) => {
    useServerStore.getState().applyStatus(update)
  })
  window.context.onServerStats((stats) => {
    useServerStore.getState().applyStats(stats)
  })
  window.addEventListener('catalyst:servers-refresh', () => {
    useServerStore.getState().refresh()
  })
  window.addEventListener('focus', () => {
    useServerStore.getState().refresh()
  })
}
