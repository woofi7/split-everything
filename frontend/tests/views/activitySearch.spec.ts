import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { RouterLinkStub } from '@vue/test-utils'
import ActivityView from '@/views/ActivityView.vue'
import { fakeApi, mountView, settle, testGroup } from '../support/viewHarness'
import { searchActivity } from '@/domain/activitySearch'

const nav = vi.hoisted(() => ({
  route: null as unknown as { params: Record<string, string>; query: Record<string, string> },
  stack: [] as Array<Record<string, string>>,
}))
const replace = vi.fn((to: { query?: Record<string, string> }) => {
  if (to.query) nav.route.query = to.query
})
const push = vi.fn((to: { query?: Record<string, string> }) => {
  nav.stack.push(nav.route.query)
  window.history.replaceState({ back: '/previous' }, '')
  if (to.query) nav.route.query = to.query
})
const back = vi.fn(() => {
  nav.route.query = nav.stack.pop() ?? {}
})

vi.mock('vue-router', () => ({
  useRoute: () => nav.route,
  useRouter: () => ({ push, replace, back }),
  RouterLink: RouterLinkStub,
}))

const entries = [
  {
    id: 3,
    groupId: 'group-1',
    groupName: 'Roommates',
    kind: 'ExpenseCreated',
    actorMemberId: null,
    actorName: 'Bob',
    subjectType: 'Expense',
    subjectId: 'exp-taxi',
    summary: 'Bob added Taxi airport',
    occurredAt: '2026-03-01T12:00:00Z',
  },
  {
    id: 2,
    groupId: 'group-1',
    groupName: 'Roommates',
    kind: 'ExpenseCreated',
    actorMemberId: null,
    actorName: 'Alice',
    subjectType: 'Expense',
    subjectId: 'exp-cafe',
    summary: 'Alice added Café',
    occurredAt: '2026-02-01T12:00:00Z',
  },
]

const mount = (items: unknown[] = entries) =>
  mountView(ActivityView, {
    api: fakeApi({ '/activity': () => ({ items }), '/groups': () => [testGroup()] }),
  })

const results = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) =>
  wrapper.findAll('[data-testid="activity-result"]').map((row) => row.text())

beforeEach(() => {
  nav.route = reactive({ params: {}, query: {} })
  nav.stack = []
  window.history.replaceState(null, '')
  replace.mockClear()
  push.mockClear()
  back.mockClear()
})

describe('searching the activity', () => {
  it('is a button by the Activity title, with no search box until it is pressed', async () => {
    const { wrapper } = await mount()
    await settle()

    expect(wrapper.find('[data-testid="open-activity-search"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="activity-search-overlay"]').exists()).toBe(false)
  })

  it('has nothing to search when nothing has happened', async () => {
    const { wrapper } = await mount([])
    await settle()

    expect(wrapper.find('[data-testid="open-activity-search"]').exists()).toBe(false)
  })

  it('opens over the screen with everything, then narrows and highlights as you type', async () => {
    const { wrapper } = await mount()
    await settle()

    await wrapper.find('[data-testid="open-activity-search"]').trigger('click')
    await settle(2)

    expect(push).toHaveBeenCalledWith({ query: { search: '1' } })
    expect(results(wrapper)).toHaveLength(2)
    expect(wrapper.find('[data-testid="activity-search-overlay"]').text()).toContain('2 entries found')

    await wrapper.find('[data-testid="activity-search"]').setValue('cafe')
    expect(results(wrapper)).toHaveLength(1)
    expect(results(wrapper)[0]).toContain('Alice added Café')
    const marks = wrapper.findAll('[data-testid="activity-result"] [data-testid="search-highlight"]').map((mark) => mark.text())
    expect(marks.join('')).toBe('Café')
    expect(wrapper.find('[data-testid="activity-search-overlay"]').text()).toContain('1 entry found')
  })

  it('closes with its button or Escape by going back', async () => {
    const { wrapper } = await mount()
    await settle()

    await wrapper.find('[data-testid="open-activity-search"]').trigger('click')
    await settle(2)
    await wrapper.find('[data-testid="close-activity-search"]').trigger('click')
    await settle(1)
    expect(back).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="activity-search-overlay"]').exists()).toBe(false)

    await wrapper.find('[data-testid="open-activity-search"]').trigger('click')
    await settle(2)
    await wrapper.find('[data-testid="activity-search"]').trigger('keydown', { key: 'Escape' })
    await settle(1)
    expect(back).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="activity-search-overlay"]').exists()).toBe(false)
  })
})

describe('searchActivity', () => {
  it('finds by person and group as well as by what happened, ignoring accents', () => {
    expect(searchActivity('bob', entries).map((match) => match.entry.id)).toEqual([3])
    expect(searchActivity('bob', entries)[0].field).toBe('person')
    expect(searchActivity('room', entries)).toHaveLength(2)
    expect(searchActivity('CAFÉ', entries).map((match) => match.entry.id)).toEqual([2])
  })

  it('returns everything in order when the query is empty', () => {
    expect(searchActivity('  ', entries).map((match) => match.entry.id)).toEqual([3, 2])
  })
})
