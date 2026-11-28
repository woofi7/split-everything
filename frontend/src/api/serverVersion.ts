import { appVersion } from '@/api/config'

export const SERVER_VERSION_HEADER = 'X-App-Version'

const RECHECK_AFTER_MS = 60_000

type Listener = (serverVersion: string) => void

const listeners = new Set<Listener>()
let lastAnnounced = 0

export function onServerVersionChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noticeServerVersion(serverVersion: string | null | undefined, now = Date.now()): void {
  const mine = appVersion()
  if (!serverVersion || serverVersion === 'dev' || mine === 'dev' || serverVersion === mine) return
  if (now - lastAnnounced < RECHECK_AFTER_MS) return

  lastAnnounced = now
  for (const listener of listeners) listener(serverVersion)
}

export function resetServerVersionCheck(): void {
  lastAnnounced = 0
  listeners.clear()
}
