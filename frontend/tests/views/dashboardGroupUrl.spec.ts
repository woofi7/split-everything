import { describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import DashboardView from '@/views/DashboardView.vue'
import { GROUP_ID, fakeApi, mountView, settle, testGroup } from '../support/viewHarness'

const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: 'group-2' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace }),
  RouterLink: RouterLinkStub,
}))

describe('opening a group by its address on a device with nothing cached', () => {
  it('shows that group, and never sends the address to another one first', async () => {
    const { wrapper, groupsStore } = await mountView(DashboardView, {
      groups: [],
      api: fakeApi({
        '/groups': () => [
          { ...testGroup(), id: GROUP_ID, name: 'Roommates' },
          { ...testGroup(), id: 'group-2', name: 'Ski trip' },
        ],
      }),
    })
    await settle()

    expect(groupsStore.mainGroupId).toBe('group-2')
    expect(wrapper.find('h1').text()).toContain('Ski trip')
    expect(replace).not.toHaveBeenCalledWith(expect.objectContaining({ params: { groupId: GROUP_ID } }))
  })
})
