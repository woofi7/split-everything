import { describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import ExpenseView from '@/views/ExpenseView.vue'
import GroupSettingsView from '@/views/GroupSettingsView.vue'
import ActivityView from '@/views/ActivityView.vue'
import StatsView from '@/views/StatsView.vue'
import { db } from '@/offline/db'
import { ALICE, GROUP_ID, fakeApi, mountView, settle, testExpense, testGroup, testSettlement, textOf } from '../support/viewHarness'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: GROUP_ID, expenseId: 'expense-1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: RouterLinkStub,
}))

describe('comments over several lines', () => {
  it('keeps the line breaks when shown', async () => {
    const { wrapper } = await mountView(ExpenseView, {
      api: fakeApi({ '/groups': () => testGroup() }),
      expenses: [testExpense()],
      comments: [{
        id: 'c1', expenseId: 'expense-1', groupId: GROUP_ID, authorMemberId: ALICE, body: 'First line\nSecond line',
        createdAt: '2026-01-05T12:00:00Z', isDeleted: false, vectorClock: {}, pending: false,
      }],
    })

    const body = wrapper.find('[data-testid="comment-body"]')
    expect(body.classes()).toContain('whitespace-pre-line')
    expect((body.element as HTMLElement).textContent).toBe('First line\nSecond line')
  })

  it('writes in a box that takes new lines, and posts on Ctrl+Enter with them kept', async () => {
    const { wrapper } = await mountView(ExpenseView, { api: fakeApi({ '/groups': () => testGroup() }), expenses: [testExpense()] })

    const box = wrapper.find('[data-testid="comment-input"]')
    expect(box.element.tagName).toBe('TEXTAREA')

    await box.setValue('Was this\nthe taxi?')
    await box.trigger('input')
    await box.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await settle()

    await vi.waitFor(async () => expect(await db.comments.count()).toBe(1))
    expect((await db.comments.toArray())[0].body).toBe('Was this\nthe taxi?')
    expect((box.element as HTMLTextAreaElement).value).toBe('')
  })
})

describe('the expense page', () => {
  it('names the country with its flag, and shows the receipt photo', async () => {
    const client = fakeApi({ '/groups': () => testGroup() })
    const { wrapper } = await mountView(ExpenseView, {
      api: client,
      expenses: [testExpense({ countryCode: 'TH', receiptId: 'receipt-1', notes: 'Booking A-1\nBike' })],
    })
    await settle()

    expect(wrapper.find('[data-testid="expense-country"]').text()).toContain('Thailand')
    expect(client.blob).toHaveBeenCalledWith('/receipts/receipt-1')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="expense-receipt"] img').exists()).toBe(true))
    wrapper.unmount()
  })

  it('shows no receipt when the photo cannot be fetched', async () => {
    const client = fakeApi({ '/groups': () => testGroup() })
    client.blob.mockRejectedValueOnce(new Error('offline'))
    const { wrapper } = await mountView(ExpenseView, { api: client, expenses: [testExpense({ receiptId: 'receipt-1' })] })
    await settle()

    expect(wrapper.find('[data-testid="expense-receipt"]').exists()).toBe(false)
  })
})

describe('optional fields in the group settings', () => {
  it('lists country and category by name only', async () => {
    const { wrapper } = await mountView(GroupSettingsView, { api: fakeApi({ '/groups': () => testGroup() }) })
    await settle()

    const section = wrapper.find('[data-testid="optional-fields"]')
    expect(section.findAll('label').map((label) => label.text())).toEqual(['Country', 'Category'])
    expect(section.findAll('input[type="checkbox"]').every((box) => !(box.element as HTMLInputElement).checked)).toBe(true)
  })

  it('turns the category on with the other settings', async () => {
    const client = fakeApi({ '/groups': () => testGroup() })
    const { wrapper } = await mountView(GroupSettingsView, { api: client })
    await settle()

    await wrapper.find('[data-testid="optional-field-category"]').setValue(true)
    await settle(1)
    await wrapper.find('[data-testid="save-settings"]').trigger('click')

    await vi.waitFor(() =>
      expect(client.patch).toHaveBeenCalledWith(`/groups/${GROUP_ID}`, expect.objectContaining({ optionalFields: ['category'] })),
    )
  })

  it('turns the country on for the group with the other settings', async () => {
    const client = fakeApi({ '/groups': () => testGroup() })
    const { wrapper } = await mountView(GroupSettingsView, { api: client })
    await settle()

    await wrapper.find('[data-testid="optional-field-country"]').setValue(true)
    await settle(1)
    await wrapper.find('[data-testid="save-settings"]').trigger('click')
    await settle()

    await vi.waitFor(() =>
      expect(client.patch).toHaveBeenCalledWith(`/groups/${GROUP_ID}`, expect.objectContaining({ optionalFields: ['country'] })),
    )
  })

  it('turns it off again, and cancelling puts it back', async () => {
    const group = testGroup({ optionalFields: ['country'] })
    const { wrapper } = await mountView(GroupSettingsView, { api: fakeApi({ '/groups': () => group }), groups: [group] })
    await settle()

    const box = wrapper.find('[data-testid="optional-field-country"]')
    expect((box.element as HTMLInputElement).checked).toBe(true)

    await box.setValue(false)
    await settle(1)
    expect(wrapper.find('[data-testid="save-bar"]').exists()).toBe(true)

    await wrapper.find('[data-testid="cancel-changes"]').trigger('click')
    await settle(1)
    expect((wrapper.find('[data-testid="optional-field-country"]').element as HTMLInputElement).checked).toBe(true)
  })

  it('cannot be changed by someone who is not an admin', async () => {
    const group = testGroup({ members: testGroup().members.map((member) => ({ ...member, role: 'Member' })) })
    const { wrapper } = await mountView(GroupSettingsView, { api: fakeApi({ '/groups': () => group }), groups: [group] })
    await settle()

    expect(wrapper.find('[data-testid="optional-field-country"]').attributes('disabled')).toBeDefined()
  })

  it('links to the duplicate finder', async () => {
    const { wrapper } = await mountView(GroupSettingsView, { api: fakeApi({ '/groups': () => testGroup() }) })

    const targets = wrapper.findAllComponents(RouterLinkStub).map((link) => (link.props('to') as { name?: string }).name)
    expect(targets).toContain('group-duplicates')
    expect(targets).not.toContain('group-import-grab')
  })
})

describe('the activity screen', () => {
  it('calls the settled section Settlements', async () => {
    const { wrapper } = await mountView(ActivityView, {
      api: fakeApi({ '/activity': () => ({ items: [] }), '/groups': () => [testGroup()] }),
      settlements: [testSettlement()],
    })

    expect(wrapper.find('[data-testid="settlements-toggle"]').text()).toContain('Settlements')
    expect(textOf(wrapper)).not.toContain('Already settled')
  })
})

describe('spending by country in the stats', () => {
  const dashboard = (byCountry: unknown) => ({
    currency: 'CAD', totalSpend: 150, myShare: 75, myPaid: 100, expenseCount: 3,
    spendOverTime: [], byMember: [], byCategory: [], byCountry,
  })

  it('lists each country with its share, and what has none', async () => {
    const { wrapper } = await mountView(StatsView, {
      api: fakeApi({
        '/stats': () => dashboard([
          { countryCode: 'TH', amount: 100, expenseCount: 2 },
          { countryCode: null, amount: 50, expenseCount: 1 },
        ]),
        '/groups': () => [testGroup()],
      }),
    })
    await settle()

    const rows = wrapper.findAll('[data-testid="country-row"]')
    expect(rows.map((row) => row.attributes('data-country'))).toEqual(['TH', ''])
    expect(rows[0].text()).toContain('Thailand')
    expect(rows[1].text()).toContain('No country')
  })

  it('has no country section when nothing has a country', async () => {
    const { wrapper } = await mountView(StatsView, {
      api: fakeApi({ '/stats': () => dashboard(null), '/groups': () => [testGroup()] }),
    })

    expect(wrapper.find('[data-testid="stats-countries"]').exists()).toBe(false)
  })
})
