import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UpdatePrompt from '@/components/ui/UpdatePrompt.vue'
import { router } from '@/router'
import { pwa, resetPwa } from '../support/pwaRegister'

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
  resetPwa()
  vi.restoreAllMocks()
  vi.useRealTimers()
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

  it('looks for a new version every few minutes, when the app comes back, and when the network does', async () => {
    vi.useFakeTimers()
    const registration = { update: vi.fn(async () => {}) }
    const wrapper = await mountPrompt()
    pwa.options?.onRegisteredSW?.('/service-worker.js', registration as never)

    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(registration.update).toHaveBeenCalledTimes(1)

    document.dispatchEvent(new Event('visibilitychange'))
    expect(registration.update).toHaveBeenCalledTimes(2)

    window.dispatchEvent(new Event('online'))
    expect(registration.update).toHaveBeenCalledTimes(3)

    wrapper.unmount()
    vi.advanceTimersByTime(10 * 60 * 1000)
    window.dispatchEvent(new Event('online'))
    expect(registration.update).toHaveBeenCalledTimes(3)
  })

  it('does not look while offline, and copes without a registration', async () => {
    const registration = { update: vi.fn(async () => {}) }
    await mountPrompt()
    pwa.options?.onRegisteredSW?.('/service-worker.js', undefined)
    pwa.options?.onRegisteredSW?.('/service-worker.js', registration as never)

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('online'))

    expect(registration.update).not.toHaveBeenCalled()
  })

  it('mentions being ready to work offline, once', async () => {
    const wrapper = await mountPrompt()

    pwa.options?.onOfflineReady?.()
    await flushPromises()

    expect(wrapper.find('[data-testid="offline-ready"]').exists()).toBe(true)
  })
})
