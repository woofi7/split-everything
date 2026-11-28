import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UpdatePrompt from '@/components/ui/UpdatePrompt.vue'
import { router } from '@/router'
import { pwa, resetPwa } from '../support/pwaRegister'
import { noticeServerVersion, resetServerVersionCheck } from '@/api/serverVersion'
import { clearToasts, toasts } from '@/ui/toasts'

const mountPrompt = async () => {
  const wrapper = mount(UpdatePrompt, { global: { stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

let routeName = 'dashboard'
let afterNavigation: (() => void) | null = null

beforeEach(() => {
  resetPwa()
  routeName = 'dashboard'
  afterNavigation = null
  vi.spyOn(router, 'currentRoute', 'get').mockImplementation(() => ({ value: { name: routeName } }) as never)
  vi.spyOn(router, 'afterEach').mockImplementation((hook) => {
    afterNavigation = hook as () => void
    return () => {
      afterNavigation = null
    }
  })
})

afterEach(() => {
  window.sessionStorage.clear()
  clearToasts()
  resetPwa()
  resetServerVersionCheck()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function newVersion(wrapper: Awaited<ReturnType<typeof mountPrompt>>) {
  pwa.options?.onNeedRefresh?.()
  await flushPromises()
  return wrapper
}

describe('UpdatePrompt', () => {
  it('says nothing while the app is up to date', async () => {
    const wrapper = await mountPrompt()

    expect(wrapper.find('[data-testid="update-prompt"]').exists()).toBe(false)
    expect(pwa.applied).toBe(false)
  })

  it('registers the worker itself, rather than waiting to be asked', async () => {
    await mountPrompt()

    expect(pwa.options?.immediate).toBe(true)
  })

  it('loads a new version on its own, reloading every tab, when nothing is being typed', async () => {
    const wrapper = await newVersion(await mountPrompt())

    expect(pwa.applied).toBe(true)
    expect(pwa.reloaded).toBe(true)
    expect(wrapper.find('[data-testid="update-prompt"]').exists()).toBe(false)
  })

  it('waits on a screen with a form, says so, and loads once the screen is left', async () => {
    routeName = 'add-expense'
    const wrapper = await newVersion(await mountPrompt())

    expect(pwa.applied).toBe(false)
    expect(wrapper.find('[data-testid="update-prompt"]').text()).toContain('when you leave this screen')

    await wrapper.find('[data-testid="dismiss-update"]').trigger('click')
    expect(wrapper.find('[data-testid="update-prompt"]').exists()).toBe(false)

    routeName = 'group'
    afterNavigation?.()
    await flushPromises()

    expect(pwa.applied).toBe(true)
  })

  it('loads straight away when asked, even on a form', async () => {
    routeName = 'edit-expense'
    const wrapper = await newVersion(await mountPrompt())

    await wrapper.find('[data-testid="apply-update"]').trigger('click')
    await flushPromises()

    expect(pwa.applied).toBe(true)
  })

  it('looks for the new version when a server response says it runs another one', async () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.1')
    const registration = { update: vi.fn(async () => {}) }
    const wrapper = await mountPrompt()
    pwa.options?.onRegisteredSW?.('/service-worker.js', undefined)
    pwa.options?.onRegisteredSW?.('/service-worker.js', registration as never)

    noticeServerVersion('v0.12.1', 1_000_000)
    expect(registration.update).not.toHaveBeenCalled()

    noticeServerVersion('v0.12.2', 1_000_000)
    expect(registration.update).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    noticeServerVersion('v0.12.3', 2_000_000)
    expect(registration.update).toHaveBeenCalledTimes(1)
  })

  it('covers the screen with an updating notice while the new version loads', async () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.4')
    const wrapper = await newVersion(await mountPrompt())

    expect(wrapper.find('[data-testid="updating"]').text()).toContain('Updating to the new version')
    expect(window.sessionStorage.getItem('split-everything.updated-from')).toBe('v0.12.4')
  })

  it('says which version it updated to once the new one is running, and only once', async () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.5')
    window.sessionStorage.setItem('split-everything.updated-from', 'v0.12.4')

    await mountPrompt()
    expect(toasts.value.map((toast) => toast.text)).toContain('Updated to v0.12.5.')
    expect(window.sessionStorage.getItem('split-everything.updated-from')).toBeNull()

    clearToasts()
    await mountPrompt()
    expect(toasts.value).toHaveLength(0)
  })

  it('says nothing when the reload brought back the same version', async () => {
    vi.stubEnv('VITE_APP_VERSION', 'v0.12.4')
    window.sessionStorage.setItem('split-everything.updated-from', 'v0.12.4')

    await mountPrompt()

    expect(toasts.value).toHaveLength(0)
  })

  it('mentions being ready to work offline, once', async () => {
    const wrapper = await mountPrompt()

    pwa.options?.onOfflineReady?.()
    await flushPromises()

    expect(wrapper.find('[data-testid="offline-ready"]').exists()).toBe(true)
  })
})
