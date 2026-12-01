import { describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import DashboardView from '@/views/DashboardView.vue'
import {
  ALICE,
  BOB,
  GROUP_ID,
  fakeApi,
  mountView,
  settle,
  testExpense,
  testGroup,
  textOf,
} from '../support/viewHarness'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: {}, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: RouterLinkStub,
}))

const twoGroups = () =>
  fakeApi({
    '/groups': () => [
      { ...testGroup(), id: GROUP_ID, name: 'Roommates' },
      { ...testGroup(), id: 'group-2', name: 'Ski trip' },
    ],
  })

describe('DashboardView on the main group', () => {
  it('names the group it is showing', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
    })
    await settle()

    expect(wrapper.find('h1').text()).toContain('Roommates')
  })

  it('does not list the other groups', async () => {
    const { wrapper } = await mountView(DashboardView, { api: twoGroups(), groups: [] })
    await settle()

    expect(textOf(wrapper)).not.toContain('Ski trip')
  })

  it('shows the expenses of that group', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense({ description: 'Groceries at Metro' })],
    })
    await settle()

    expect(textOf(wrapper)).toContain('Groceries at Metro')
  })

  it('shows the dates of those expenses', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense({ spentAt: '2026-03-14T12:00:00Z' })],
    })
    await settle()

    expect(textOf(wrapper)).toMatch(/14 Mar|Mar 14/)
  })

  it('shows this month\'s spending, as a pie', async () => {
    const thisMonth = new Date()
    thisMonth.setDate(4)

    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [
        testExpense({
          id: 'now',
          amount: 100,
          amountInBaseCurrency: 100,
          spentAt: thisMonth.toISOString(),
        }),
        testExpense({
          id: 'old',
          amount: 500,
          amountInBaseCurrency: 500,
          spentAt: '2025-02-02T12:00:00Z',
        }),
      ],
    })
    await settle()

    expect(wrapper.find('[data-testid="centre-total"]').text()).toContain('$100.00')
  })

  it('counts each payer of a shared expense for what they put in', async () => {
    const thisMonth = new Date()
    thisMonth.setDate(4)

    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [
        testExpense({
          amount: 65,
          amountInBaseCurrency: 65,
          spentAt: thisMonth.toISOString(),
          payers: [
            { memberId: ALICE, amount: 40, amountInBaseCurrency: 40 },
            { memberId: BOB, amount: 25, amountInBaseCurrency: 25 },
          ],
        }),
      ],
    })
    await settle()

    expect(wrapper.findAll('[data-testid="legend-row"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="centre-total"]').text()).toContain('$65.00')
  })

  it('says nothing was spent this month rather than nothing at all', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [
        testExpense({ spentAt: '2025-02-02T12:00:00Z', amount: 40, amountInBaseCurrency: 40 }),
      ],
    })
    await settle()

    expect(wrapper.find('[data-testid="pie-empty"]').text()).toContain('this month')
  })

  it('totals the expenses beside their heading', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [
        testExpense({ id: 'e1', amount: 60, amountInBaseCurrency: 60 }),
        testExpense({ id: 'e2', amount: 40, amountInBaseCurrency: 40 }),
      ],
    })
    await settle()

    expect(wrapper.find('[data-testid="group-total"]').text()).toBe('$100.00')
  })

  it('says which of the balances is yours', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense({ paidByMemberId: ALICE })],
    })
    await settle()

    const rows = wrapper.findAll('li')
    const mine = rows.find((row) => row.find('[data-testid="your-balance"]').exists())
    expect(mine).toBeDefined()
    expect(mine!.text()).toContain('Alice')
    expect(mine!.text()).toContain('30.00')
  })

  it('marks exactly one balance as yours', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense({ paidByMemberId: ALICE })],
    })
    await settle()

    expect(wrapper.findAll('[data-testid="your-balance"]')).toHaveLength(1)
  })

  it('changes group from the mark on the left', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
    })
    await settle()

    const mark = wrapper.find('[data-testid="group-mark"]')
    expect(mark.exists()).toBe(true)
    expect(mark.element.tagName).toBe('BUTTON')
    expect(mark.attributes('aria-label')).toContain('Change group')
  })

  it('offers a way to change group even with only one', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
    })
    await settle()

    expect(wrapper.find('[data-testid="group-mark"]').exists()).toBe(true)
  })

  it('opens the picker when the mark is pressed', async () => {
    const { wrapper } = await mountView(DashboardView, { api: twoGroups(), groups: [] })
    await settle()

    await wrapper.find('[data-testid="group-mark"]').trigger('click')
    await settle(1)

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(textOf(wrapper)).toContain('Ski trip')
  })

  it('sends the gear straight to the settings, with no menu in between', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
    })
    await settle()

    const gear = wrapper.find('[data-testid="group-settings-link"]')
    expect(gear.exists()).toBe(true)
    expect(wrapper.find('[data-testid="group-menu"]').exists()).toBe(false)
    expect(JSON.stringify(
      wrapper.findAllComponents(RouterLinkStub).map((link) => link.props().to),
    )).toContain('group-settings')
  })

  it('follows the group that was picked', async () => {
    const { wrapper, groupsStore } = await mountView(DashboardView, {
      api: twoGroups(),
      groups: [],
    })
    await settle()

    groupsStore.setMainGroup('group-2')
    await settle()

    expect(wrapper.find('h1').text()).toContain('Ski trip')
  })

  it('asks you to make a group when there are none', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => [] }),
      groups: [],
    })
    await settle()

    expect(textOf(wrapper)).toContain('No groups yet')
  })

  it('links to settling up for that group', async () => {
    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense({ paidByMemberId: ALICE })],
    })
    await settle()

    const targets = wrapper.findAllComponents(RouterLinkStub)
      .map((link) => JSON.stringify(link.props().to)).join(' ')
    expect(targets).toContain('settle')
  })

  it('says it is offline when the refresh failed but shows the cache', async () => {
    const api = fakeApi({ '/groups': () => testGroup() })
    api.get.mockRejectedValue(new Error('offline'))

    const { wrapper } = await mountView(DashboardView, { api })
    await settle()

    expect(textOf(wrapper)).toContain('Roommates')
    expect(wrapper.text()).toContain('Offline')
  })

  it('asks whether there is a new version when pulled down', async () => {
    const update = vi.fn(async () => {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: vi.fn(async () => ({ update })) },
    })

    const { wrapper } = await mountView(DashboardView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense()],
    })
    await settle()

    wrapper.findComponent({ name: 'PullToRefresh' }).vm.$emit('refresh')
    await settle()

    expect(update).toHaveBeenCalled()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  describe('the order of the dashboard', () => {
    it('runs pie, then balances, then expenses', async () => {
      const thisMonth = new Date()
      thisMonth.setDate(4)

      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [testExpense({ paidByMemberId: ALICE, spentAt: thisMonth.toISOString() })],
      })
      await settle()

      const html = wrapper.html()
      const pie = html.indexOf('data-testid="centre-total"')
      const balances = html.indexOf('>Balances<')
      const expensesHeading = html.indexOf('>Expenses<')

      expect(pie).toBeGreaterThan(-1)
      expect(balances).toBeGreaterThan(pie)
      expect(expensesHeading).toBeGreaterThan(balances)
    })

    it('has no card of its own for your balance', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
      })
      await settle()

      expect(wrapper.find('[data-testid="balance-line"]').exists()).toBe(false)
      expect(textOf(wrapper)).not.toContain('Your balance')
    })

    it('puts settling up in the balances card', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [testExpense({ paidByMemberId: ALICE })],
      })
      await settle()

      const card = wrapper
        .findAll('section')
        .find((section) => section.text().includes('Balances'))

      expect(card!.find('[data-testid="settle-up"]').exists()).toBe(true)
    })

    it('opens the settlement form on this group from settle up', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [testExpense({ paidByMemberId: ALICE })],
      })
      await settle()

      const link = wrapper
        .findAllComponents(RouterLinkStub)
        .find((candidate) => candidate.attributes('data-testid') === 'settle-up')

      expect(link!.props().to).toEqual({ name: 'add-settlement', query: { groupId: GROUP_ID } })
    })

    it('leaves the transfers to the settlement page', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [testExpense({ paidByMemberId: ALICE })],
      })
      await settle()

      expect(wrapper.find('[data-testid="toggle-simplify"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Settle up in 1 transfer')
      expect(wrapper.find('[data-testid="settle-up"]').exists()).toBe(true)
    })
  })

  describe('expenses by month', () => {
    const inMonth = (monthsBack: number, day = 15) => {
      const now = new Date()
      return new Date(now.getFullYear(), now.getMonth() - monthsBack, day, 12).toISOString()
    }

    const acrossMonths = () => [
      testExpense({ id: 'now-1', description: 'This month', spentAt: inMonth(0, 3) }),
      testExpense({ id: 'now-2', description: 'Also this month', spentAt: inMonth(0, 9) }),
      testExpense({ id: 'old-1', description: 'Last month', spentAt: inMonth(1) }),
      testExpense({ id: 'older-1', description: 'The month before', spentAt: inMonth(2) }),
    ]

    it('gives each month its own heading', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: acrossMonths(),
      })
      await settle()

      expect(wrapper.findAll('[data-testid="month-toggle"]')).toHaveLength(3)
    })

    it('opens the current month and leaves the rest closed', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: acrossMonths(),
      })
      await settle()

      const text = textOf(wrapper)
      expect(text).toContain('This month')
      expect(text).toContain('Also this month')
      expect(text).not.toContain('Last month')
      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(2)
    })

    it('opens a month when its heading is tapped', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: acrossMonths(),
      })
      await settle()

      await wrapper.findAll('[data-testid="month-toggle"]')[1].trigger('click')
      await settle()

      expect(textOf(wrapper)).toContain('Last month')
      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(3)
    })

    it('animates the expenses in when a month is opened, not when it loads', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: acrossMonths(),
      })
      await settle()

      expect(wrapper.find('.month-opening').exists()).toBe(false)

      await wrapper.findAll('[data-testid="month-toggle"]')[1].trigger('click')
      await settle()

      const opened = wrapper.findAll('[data-testid="month-expenses"]')
      expect(opened.some((list) => list.classes().includes('month-opening') && list.text().includes('Last month'))).toBe(true)
    })

    it('closes the month that was open when it is tapped again', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: acrossMonths(),
      })
      await settle()

      await wrapper.findAll('[data-testid="month-toggle"]')[0].trigger('click')
      await settle()

      expect(wrapper.findAll('[data-testid="month-toggle"]')[0].attributes('aria-expanded')).toBe(
        'false',
      )
      expect(wrapper.find('.month-closing').exists()).toBe(true)
      await vi.waitFor(() => expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(0))
      expect(wrapper.find('.month-closing').exists()).toBe(false)
    })

    it('totals each month on its heading, open or closed', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [
          testExpense({ id: 'a', amount: 25, amountInBaseCurrency: 25, spentAt: inMonth(0, 2) }),
          testExpense({ id: 'b', amount: 75, amountInBaseCurrency: 75, spentAt: inMonth(0, 4) }),
          testExpense({ id: 'c', amount: 10, amountInBaseCurrency: 10, spentAt: inMonth(1) }),
        ],
      })
      await settle()

      const totals = wrapper.findAll('[data-testid="month-total"]').map((row) => row.text())
      expect(totals[0]).toBe('$100.00')
      expect(totals[1]).toBe('$10.00')
    })

    it('opens the most recent month when nothing was spent this one', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: [testExpense({ description: 'Quiet since', spentAt: inMonth(2) })],
      })
      await settle()

      expect(textOf(wrapper)).toContain('Quiet since')
    })
  })

  describe('how a finished month went', () => {
    const inMonth = (monthsBack: number, day = 15) => {
      const now = new Date()
      return new Date(now.getFullYear(), now.getMonth() - monthsBack, day, 12).toISOString()
    }

    const history = () => [
      testExpense({ id: 'now', description: 'This month', spentAt: inMonth(0, 2) }),
      testExpense({
        id: 'last-rent',
        description: 'Rent',
        amount: 900,
        amountInBaseCurrency: 900,
        spentAt: inMonth(1, 2),
        payers: [{ memberId: ALICE, amount: 900, amountInBaseCurrency: 900 }],
      }),
      testExpense({
        id: 'last-beer',
        description: 'Beer',
        amount: 100,
        amountInBaseCurrency: 100,
        spentAt: inMonth(1, 9),
        payers: [{ memberId: BOB, amount: 100, amountInBaseCurrency: 100 }],
      }),
      testExpense({
        id: 'older',
        description: 'Groceries',
        amount: 400,
        amountInBaseCurrency: 400,
        spentAt: inMonth(2, 5),
        payers: [{ memberId: ALICE, amount: 400, amountInBaseCurrency: 400 }],
      }),
    ]

    async function openMonth(
      wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'],
      index: number,
    ) {
      await wrapper.findAll('[data-testid="month-toggle"]')[index].trigger('click')
      await settle()
    }

    it('says who paid for the month', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: history(),
      })
      await settle()

      await openMonth(wrapper, 1)

      const recap = wrapper.findAll('[data-testid="month-recap"]')[1]
      const members = recap.findAll('[data-testid="recap-member"]').map((row) => row.text())

      expect(members[0]).toContain('Alice')
      expect(members[0]).toContain('900.00')
      expect(members[1]).toContain('Bob')
    })

    it('names the biggest single expense', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: history(),
      })
      await settle()

      await openMonth(wrapper, 1)

      const biggest = wrapper.findAll('[data-testid="recap-biggest"]')[1].text()
      expect(biggest).toContain('Rent')
      expect(biggest).toContain('900.00')
    })

    it('compares the month with the one before and with a usual month', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: history(),
      })
      await settle()

      await openMonth(wrapper, 1)

      const comparison = wrapper.find('[data-testid="recap-comparison"]').text()
      expect(comparison).toContain('600.00 more than')
      expect(comparison).toContain('600.00 above')
    })

    it('describes the running month, and compares it with nothing', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: history(),
      })
      await settle()

      const recap = wrapper.findAll('[data-testid="month-recap"]')[0]
      expect(recap.exists()).toBe(true)
      expect(recap.findAll('[data-testid="recap-member"]').length).toBeGreaterThan(0)

      expect(recap.find('[data-testid="recap-comparison"]').exists()).toBe(false)
    })
  })

  describe('a long expense list', () => {
    function manyExpenses(count: number) {
      return Array.from({ length: count }, (_, index) =>
        testExpense({
          id: `expense-${String(index).padStart(3, '0')}`,
          paidByMemberId: ALICE,
          description: `Expense ${index}`,
          spentAt: new Date(Date.UTC(2026, 0, 15, 12, index)).toISOString(),
        }),
      )
    }

    function withObserver() {
      const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
      class FakeObserver {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          callbacks.push(callback)
        }
        observe() {}
        disconnect() {}
      }
      vi.stubGlobal('IntersectionObserver', FakeObserver)
      return { scrollToFoot: () => callbacks.at(-1)?.([{ isIntersecting: true }]) }
    }

    it('shows the first twenty and no more', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(45),
      })
      await settle()

      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(20)
    })

    it('says how many are left', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(45),
      })
      await settle()

      expect(wrapper.find('[data-testid="show-more-expenses"]').text()).toContain('25 left')
    })

    it('loads the next page when the foot of the list is reached', async () => {
      const observer = withObserver()
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(45),
      })
      await settle()

      observer.scrollToFoot()
      await settle(1)

      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(40)
      vi.unstubAllGlobals()
    })

    it('keeps loading until there is nothing left', async () => {
      const observer = withObserver()
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(45),
      })
      await settle()

      for (let page = 0; page < 5; page++) {
        observer.scrollToFoot()
        await settle(1)
      }

      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(45)
      expect(wrapper.find('[data-testid="expenses-sentinel"]').exists()).toBe(false)
      vi.unstubAllGlobals()
    })

    it('loads more on a tap, for anything that cannot watch', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(45),
      })
      await settle()

      await wrapper.find('[data-testid="show-more-expenses"]').trigger('click')
      await settle(1)

      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(40)
    })

    it('shows no foot when everything fits', async () => {
      const { wrapper } = await mountView(DashboardView, {
        api: fakeApi({ '/groups': () => testGroup() }),
        expenses: manyExpenses(3),
      })
      await settle()

      expect(wrapper.findAll('[data-testid="expense-card"]')).toHaveLength(3)
      expect(wrapper.find('[data-testid="expenses-sentinel"]').exists()).toBe(false)
    })
  })
})
