import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ServerRecord, ServerStats } from '@shared/types'
import { useServerStore as store } from '../stores/serverStore'

const lobby: ServerRecord = {
  id: 'lobby', name: 'Lobby', framework: 'Paper', version: '1.21.1', players: '1/20',
  serverPath: 'lobby', status: 'Online', ramMB: 1024, createdAt: '2026-01-01',
}
const stats: ServerStats = {
  serverId: lobby.id, onlinePlayers: ['Anna'], playerCount: 1, maxPlayers: 20,
  tps: 20, memoryUsedMB: 400, memoryMaxMB: 1024,
}

beforeEach(() => {
  store.setState({ servers: [lobby], stats: {}, loaded: true, events: [] })
})
afterEach(() => {
  vi.unstubAllGlobals()
  store.setState(store.getInitialState(), true)
})

test('retains the server list through telemetry and duplicate status events', () => {
  const { servers, applyStats, applyStatus } = store.getState()
  applyStats(stats)
  applyStats({ ...stats, tps: 18, memoryUsedMB: 500 })
  applyStatus({ serverId: lobby.id, status: 'Online', players: '1/20' })
  expect(store.getState().servers).toBe(servers)
  expect(store.getState().stats.lobby.tps).toBe(18)
  expect(store.getState().events).toEqual([])

  applyStats({ ...stats, playersKnown: false, playerCount: 0 })
  expect(store.getState().servers).toBe(servers)
  applyStats({ ...stats, playerCount: 2 })
  expect(store.getState().servers[0].players).toBe('2/20')
  expect(servers[0].players).toBe('1/20')
  applyStatus({ serverId: lobby.id, status: 'Offline', players: '0/20' })
  applyStats(stats)
  expect(store.getState().stats.lobby).toBeUndefined()
  expect(store.getState().events).toHaveLength(1)
})

test('a late focus refresh cannot undo a connection or a status event', async () => {
  const link = { proxyId: 'proxy', alias: 'lobby', port: 25566, primary: true }
  let finish!: (servers: ServerRecord[]) => void
  const getServers = vi.fn()
    .mockReturnValueOnce(new Promise<ServerRecord[]>(resolve => { finish = resolve }))
    .mockResolvedValueOnce([{ ...lobby, proxyLink: link }])
  vi.stubGlobal('context', { getServers })
  const { refresh, applyStatus } = store.getState()
  const focus = refresh()
  const connected = refresh()
  applyStatus({ serverId: lobby.id, status: 'Offline', players: '0/20' })
  await connected
  finish([lobby])
  await focus
  expect(store.getState().servers[0]).toMatchObject({ proxyLink: link, status: 'Offline', players: '0/20' })
})

test('a pending refresh does not resurrect a deleted server', async () => {
  vi.stubGlobal('context', { getServers: async () => [lobby] })
  const pending = store.getState().refresh()
  store.getState().removeServer(lobby.id)
  await pending
  expect(store.getState().servers).toEqual([])
})
