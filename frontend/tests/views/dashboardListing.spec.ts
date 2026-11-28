import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import DashboardView from '@/views/DashboardView.vue'
import { BOB, GROUP_ID, fakeApi, mountView, settle, testExpense, testGroup, waitFor } from '../support/viewHarness'

let routeQuery: Record<string, string> = {}
const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: GROUP_ID }, query: routeQuery }),
  useRouter: () => ({ push: vi.fn(), replace }),
  RouterLink: RouterLinkStub,
}))

const today = new Date().toISOString().slice(0, 10)
const at = (day: string) => `${day}T12:00:00Z`

const mount = (expenses: ReturnType<typeof testExpense>[]) =>
  mountView(DashboardView, { api: fakeApi({ '/groups': () => testGroup() }), groups: [testGroup()], expenses })

const order = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper'], selector = '[data-testid="expense-card"]') =>
  wrapper.findAll(selector).map((card) => card.attributes('data-expense-id'))

beforeEach(() => {
  routeQuery = {}
  replace.mockClear()
})

describe('the expense list', () => {
  it('keeps a new expense waiting to sync on top, whatever its date', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'synced', spentAt: at(today), createdAt: `${today}T18:00:00Z` }),
      testExpense({ id: 'waiting', spentAt: '2025-01-01T12:00:00Z', pending: true, serverSeq: 0 }),
    ])

    const waiting = wrapper.find('[data-testid="waiting-expenses"]')
    expect(waiting.exists()).toBe(true)
    expect(order(waiting as never)).toEqual(['waiting'])
    expect(order(wrapper)[0]).toBe('waiting')
    expect(order(wrapper).filter((id) => id === 'waiting')).toHaveLength(1)
  })

  it('leaves an edit waiting to sync where its date puts it', async () => {
    const { wrapper } = await mount([testExpense({ id: 'edited', spentAt: at(today), pending: true, serverSeq: 4 })])

    expect(wrapper.find('[data-testid="waiting-expenses"]').exists()).toBe(false)
    expect(order(wrapper)).toEqual(['edited'])
  })

  it('orders one day by when each expense was added, latest first', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'noon', spentAt: at(today), createdAt: `${today}T12:00:00Z` }),
      testExpense({ id: 'five', spentAt: at(today), createdAt: `${today}T17:00:00Z` }),
    ])

    expect(order(wrapper)).toEqual(['five', 'noon'])
  })

  it('shows only the waiting expenses when nothing else exists yet', async () => {
    const { wrapper } = await mount([testExpense({ id: 'waiting', pending: true, serverSeq: 0 })])

    expect(wrapper.text()).not.toContain('No expenses yet')
  })

  it('puts the flag of the country in the corner of the card', async () => {
    const { wrapper } = await mount([testExpense({ id: 'thai', spentAt: at(today), countryCode: 'TH' })])

    await waitFor(() => wrapper.find('[data-testid="expense-flag"]').element?.tagName === 'IMG')
    const flag = wrapper.find('[data-testid="expense-flag"]')
    expect(flag.attributes('data-country')).toBe('TH')
    expect(flag.attributes('src')).toContain('th')
    expect(flag.classes()).toEqual(expect.arrayContaining(['absolute', 'top-0', 'right-0', 'h-full']))
  })
})

describe('the highlight of an expense just added', () => {
  it('highlights it once, then takes it out of the address so a reopen does not scroll again', async () => {
    routeQuery = { month: `${today.slice(0, 8)}01`, added: 'fresh' }

    const { wrapper, expensesStore } = await mount([testExpense({ id: 'fresh', spentAt: at(today) })])
    await settle()

    expect(wrapper.find('[data-expense-id="fresh"]').classes()).toContain('ring-2')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith({ query: {} })

    await expensesStore.hydrate()
    await settle()
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('finds it among the waiting ones too', async () => {
    routeQuery = { added: 'fresh', keep: 'this' }

    const { wrapper } = await mount([testExpense({ id: 'fresh', pending: true, serverSeq: 0 })])
    await settle()

    expect(wrapper.find('[data-testid="waiting-expenses"] [data-expense-id="fresh"]').classes()).toContain('ring-2')
    expect(replace).toHaveBeenCalledWith({ query: { keep: 'this' } })
  })
})

describe('searching the expenses', () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    testExpense({ id: `taxi-${index}`, description: `Taxi ${index}`, spentAt: at(today), createdAt: `${today}T0${index % 10}:00:00Z` }),
  )

  const openSearch = async (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => {
    await wrapper.find('[data-testid="open-search"]').trigger('click')
    await settle(1)
  }

  const inSearch = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) =>
    order(wrapper as never, '[data-testid="search-results"] [data-testid="expense-card"]')

  it('is a button by the Expenses title, with no search box until it is pressed', async () => {
    const { wrapper } = await mount([testExpense({ spentAt: at(today) })])

    expect(wrapper.find('[data-testid="open-search"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="expense-search"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="search-overlay"]').exists()).toBe(false)
  })

  it('has nothing to search when the group has no expenses', async () => {
    const { wrapper } = await mount([])

    expect(wrapper.find('[data-testid="open-search"]').exists()).toBe(false)
  })

  it('opens over the screen showing every expense, newest first, then narrows as you type', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'dinner', description: 'Dinner', amount: 60, spentAt: at(today) }),
      testExpense({ id: 'cafe', description: 'Café', amount: 4.5, amountInBaseCurrency: 4.5, spentAt: '2024-03-02T12:00:00Z', paidByMemberId: BOB }),
    ])
    await openSearch(wrapper)

    const overlay = wrapper.find('[data-testid="search-overlay"]')
    expect(overlay.classes()).toEqual(expect.arrayContaining(['fixed', 'inset-0']))
    expect(inSearch(wrapper)).toEqual(['dinner', 'cafe'])
    expect(overlay.text()).toContain('2 expenses found')

    await wrapper.find('[data-testid="expense-search"]').setValue('cafe')
    expect(inSearch(wrapper)).toEqual(['cafe'])
    const marks = wrapper.findAll('[data-testid="search-results"] [data-expense-id="cafe"] [data-testid="search-highlight"]').map((mark) => mark.text())
    expect(marks.join('')).toBe('Café')
    const narrowed = wrapper.find('[data-testid="search-overlay"]').text()
    expect(narrowed).toContain('1 expense found')
    expect(narrowed).toContain('2024')
  })

  it('closes with its button or Escape, and starts over the next time', async () => {
    const { wrapper } = await mount([testExpense({ id: 'dinner', description: 'Dinner', spentAt: at(today) })])

    await openSearch(wrapper)
    await wrapper.find('[data-testid="expense-search"]').setValue('zzz')
    await wrapper.find('[data-testid="close-search"]').trigger('click')
    expect(wrapper.find('[data-testid="search-overlay"]').exists()).toBe(false)

    await openSearch(wrapper)
    expect((wrapper.find('[data-testid="expense-search"]').element as HTMLInputElement).value).toBe('')
    expect(inSearch(wrapper)).toEqual(['dinner'])

    await wrapper.find('[data-testid="expense-search"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[data-testid="search-overlay"]').exists()).toBe(false)
  })

  it('closes when an expense is picked from it', async () => {
    const { wrapper } = await mount([testExpense({ id: 'dinner', description: 'Dinner', spentAt: at(today) })])
    await openSearch(wrapper)

    await wrapper.find('[data-testid="search-results"] li').trigger('click')
    expect(wrapper.find('[data-testid="search-overlay"]').exists()).toBe(false)
  })

  it('finds by price, category and country, and shows what matched under the name', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'ride', description: 'Ride', amount: 36, amountInBaseCurrency: 36, categoryKey: 'transport', countryCode: 'TH', spentAt: at(today) }),
      testExpense({ id: 'other', description: 'Other', amount: 12, amountInBaseCurrency: 12, spentAt: at(today) }),
    ])
    await openSearch(wrapper)

    for (const [query, line] of [['thailand', 'Thailand'], ['36.00', '36.00 CAD']] as const) {
      await wrapper.find('[data-testid="expense-search"]').setValue(query)
      expect(inSearch(wrapper)[0]).toBe('ride')
      expect(wrapper.find('[data-testid="search-results"] [data-expense-id="ride"] [data-testid="search-match"]').text()).toBe(line)
    }
  })

  it('finds by the day it was spent', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'old', description: 'Old', spentAt: '2024-03-02T12:00:00Z' }),
      testExpense({ id: 'new', description: 'New', spentAt: at(today) }),
    ])
    await openSearch(wrapper)

    await wrapper.find('[data-testid="expense-search"]').setValue('march 2 2024')
    expect(inSearch(wrapper)[0]).toBe('old')
    expect(wrapper.find('[data-testid="search-results"] [data-expense-id="old"] [data-testid="search-match"]').text()).toBe('March 2, 2024')
  })

  it('pages long lists', async () => {
    const { wrapper } = await mount(many)
    await openSearch(wrapper)

    expect(wrapper.findAll('[data-testid="search-results"] [data-testid="expense-card"]')).toHaveLength(50)
    expect(wrapper.find('[data-testid="search-results"]').text()).toContain('60 expenses found')

    const more = wrapper.findAll('[data-testid="search-results"] button').find((button) => button.text().includes('Show more'))
    await more!.trigger('click')
    expect(wrapper.findAll('[data-testid="search-results"] [data-testid="expense-card"]')).toHaveLength(60)

    await wrapper.find('[data-testid="expense-search"]').setValue('taxi 1')
    expect(wrapper.findAll('[data-testid="search-results"] [data-testid="expense-card"]').length).toBeLessThanOrEqual(50)
  })
})
