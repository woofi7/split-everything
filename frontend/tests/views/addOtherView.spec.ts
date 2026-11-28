import { describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import AddOtherView from '@/views/AddOtherView.vue'
import { GROUP_ID, fakeApi, mountView, testGroup } from '../support/viewHarness'

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: {}, query: route.query }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: RouterLinkStub,
}))

const targets = (wrapper: Awaited<ReturnType<typeof mountView>>['wrapper']) =>
  Object.fromEntries(
    wrapper.findAllComponents(RouterLinkStub)
      .filter((link) => link.attributes('data-testid')?.startsWith('other-'))
      .map((link) => [link.attributes('data-testid'), link.props('to')]),
  )

describe('the Other tab', () => {
  it('offers a payment and a receipt scan for the group being looked at, with Other marked', async () => {
    route.query = {}
    const { wrapper, groupsStore } = await mountView(AddOtherView, { api: fakeApi({ '/groups': () => [testGroup()] }) })
    groupsStore.setMainGroup(GROUP_ID)
    await wrapper.vm.$nextTick()

    expect(targets(wrapper)).toEqual({
      'other-payment': { name: 'add-payment', query: { groupId: GROUP_ID } },
      'other-receipt': { name: 'receipt-expense', params: { groupId: GROUP_ID } },
    })
    expect(wrapper.find('[data-testid="record-other"]').attributes('aria-current')).toBe('page')
  })

  it('takes the group from the address when given', async () => {
    route.query = { groupId: 'group-9' }
    const { wrapper } = await mountView(AddOtherView, { api: fakeApi({ '/groups': () => [testGroup()] }) })

    expect(targets(wrapper)['other-receipt']).toEqual({ name: 'receipt-expense', params: { groupId: 'group-9' } })
  })

  it('offers only the payment when there is no group yet', async () => {
    route.query = {}
    const { wrapper } = await mountView(AddOtherView, { api: fakeApi({ '/groups': () => [] }), groups: [] })

    expect(Object.keys(targets(wrapper))).toEqual(['other-payment'])
    expect(targets(wrapper)['other-payment']).toEqual({ name: 'add-payment', query: {} })
  })
})
