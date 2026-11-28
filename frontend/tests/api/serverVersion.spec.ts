import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '@/api/client'
import { noticeServerVersion, onServerVersionChanged, resetServerVersionCheck } from '@/api/serverVersion'

afterEach(() => {
  resetServerVersionCheck()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('the version the server says it runs', () => {
  it('announces a server on another version, at most once a minute', () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.1')
    const heard = vi.fn()
    onServerVersionChanged(heard)

    noticeServerVersion('v0.12.2', 1_000_000)
    noticeServerVersion('v0.12.2', 1_030_000)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledWith('v0.12.2')

    noticeServerVersion('v0.12.2', 1_061_000)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('says nothing when the versions match, are missing, or either side is a development build', () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.1')
    const heard = vi.fn()
    onServerVersionChanged(heard)

    for (const version of ['v0.12.1', null, undefined, '', 'dev']) noticeServerVersion(version, 5_000_000)
    expect(heard).not.toHaveBeenCalled()

    vi.stubEnv('VITE_APP_VERSION', 'dev')
    noticeServerVersion('v0.12.2', 5_000_000)
    expect(heard).not.toHaveBeenCalled()
  })

  it('stops telling a listener that left', () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.1')
    const heard = vi.fn()
    const leave = onServerVersionChanged(heard)
    leave()

    noticeServerVersion('v0.12.2', 9_000_000)
    expect(heard).not.toHaveBeenCalled()
  })

  it('is read from every response the client gets, errors included', async () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.1')
    const heard = vi.fn()
    onServerVersionChanged(heard)
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response('{"title":"Nope"}', { status: 404, headers: { 'X-App-Version': 'v0.12.2', 'Content-Type': 'application/json' } }),
    ))
    const client = new ApiClient({ baseUrl: '/api', getAccessToken: () => null, getDeviceId: () => null, onUnauthorized: vi.fn() })

    await client.get('/groups').catch(() => {})

    expect(heard).toHaveBeenCalledWith('v0.12.2')
  })
})
