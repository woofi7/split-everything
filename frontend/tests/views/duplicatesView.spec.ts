import { describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import DuplicatesView from '@/views/DuplicatesView.vue'
import { db } from '@/offline/db'
import { BOB, GROUP_ID, chooseOption, fakeApi, mountView, testExpense, testGroup, textOf } from '../support/viewHarness'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: GROUP_ID }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: RouterLinkStub,
}))

const pair = [
  testExpense({ id: 'dinner-a', description: 'Dinner at Joe', spentAt: '2026-11-01T12:00:00Z', createdAt: '2026-11-01T20:00:00Z' }),
  testExpense({ id: 'dinner-b', description: 'dinner at joe', spentAt: '2026-11-01T12:00:00Z', createdAt: '2026-11-01T21:00:00Z', categoryKey: 'dining', notes: 'with Bob', paidByMemberId: BOB, payers: [{ memberId: BOB, amount: 60, amountInBaseCurrency: 60 }] }),
]

const mount = (expenses = pair, group = testGroup()) =>
  mountView(DuplicatesView, { api: fakeApi({ '/groups': () => group }), groups: [group], expenses })

describe('the duplicate finder', () => {
  it('shows each likely pair, suggests keeping the fuller one, and marks what differs', async () => {
    const { wrapper } = await mount()

    const clusters = wrapper.findAll('[data-testid="duplicate-cluster"]')
    expect(clusters).toHaveLength(1)
    expect(clusters[0].text()).toContain('Very likely')
    expect(clusters[0].text()).toContain('Bob paid')

    const kept = clusters[0].find('[data-expense-id="dinner-b"] [data-testid="keep-choice"]')
    expect((kept.element as HTMLInputElement).checked).toBe(true)
    expect(clusters[0].find('.text-accent').exists()).toBe(true)
  })

  it('deletes the ones not kept', async () => {
    const { wrapper } = await mount()

    await wrapper.find('[data-expense-id="dinner-a"] [data-testid="keep-choice"]').setValue(true)
    await wrapper.find('[data-testid="resolve-duplicates"]').trigger('click')
    await vi.waitFor(async () => expect((await db.expenses.get('dinner-b'))?.isDeleted).toBe(true))
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('Deleted 1 duplicate.'))
    expect((await db.expenses.get('dinner-a'))?.isDeleted).toBe(false)
    expect(textOf(wrapper)).toContain('Deleted 1 duplicate.')
    expect(wrapper.find('[data-testid="no-duplicates"]').exists()).toBe(true)
  })

  it('remembers a pair that is not a duplicate for the whole group', async () => {
    const client = fakeApi({
      '/groups': () => testGroup(),
      [`/groups/${GROUP_ID}/dismissed-duplicates`]: () => ({ ...testGroup(), dismissedDuplicates: ['dinnera|dinnerb'] }),
    })
    const { wrapper } = await mountView(DuplicatesView, { api: client, expenses: pair })

    await wrapper.find('[data-testid="dismiss-duplicates"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="no-duplicates"]').exists()).toBe(true))

    expect(client.post).toHaveBeenCalledWith(`/groups/${GROUP_ID}/dismissed-duplicates`, { expenseIds: expect.arrayContaining(['dinner-a', 'dinner-b']) })
    expect(wrapper.find('[data-testid="no-duplicates"]').exists()).toBe(true)
  })

  it('says so when the pair cannot be saved', async () => {
    const client = fakeApi({
      '/groups': () => testGroup(),
      [`/groups/${GROUP_ID}/dismissed-duplicates`]: () => {
        throw new Error('offline')
      },
    })
    const { wrapper } = await mountView(DuplicatesView, { api: client, expenses: pair })

    await wrapper.find('[data-testid="dismiss-duplicates"]').trigger('click')
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('offline'))
  })

  it('widens the dates when asked, and offers to delete several at once', async () => {
    const spread = [
      testExpense({ id: 'a', description: 'Coffee', amount: 4, amountInBaseCurrency: 4, spentAt: '2026-11-01T12:00:00Z' }),
      testExpense({ id: 'b', description: 'Coffee', amount: 4, amountInBaseCurrency: 4, spentAt: '2026-11-04T12:00:00Z', currency: 'EUR' }),
      testExpense({ id: 'c', description: 'Coffee', amount: 4, amountInBaseCurrency: 4, spentAt: '2026-11-04T12:00:00Z', pending: true }),
    ]
    const { wrapper } = await mount(spread)
    expect(wrapper.find('[data-testid="duplicate-cluster"]').text()).toContain('Delete the other')

    await chooseOption(wrapper, 'duplicate-window', '3')
    expect(wrapper.find('[data-testid="duplicate-cluster"]').text()).toContain('Delete the 2 others')
    expect(textOf(wrapper)).toContain('1 possible duplicate')
  })

  it('calls a pair a day apart only possible', async () => {
    const { wrapper } = await mount([
      testExpense({ id: 'a', description: 'Coffee', spentAt: '2026-11-01T12:00:00Z' }),
      testExpense({ id: 'b', description: 'Coffee', spentAt: '2026-11-02T12:00:00Z' }),
      testExpense({ id: 'c', description: 'Bread', amount: 3, amountInBaseCurrency: 3, spentAt: '2026-11-02T12:00:00Z' }),
      testExpense({ id: 'd', description: 'Bread', amount: 3, amountInBaseCurrency: 3, spentAt: '2026-11-02T12:00:00Z' }),
    ])

    expect(textOf(wrapper)).toContain('2 possible duplicates')
    expect(wrapper.findAll('[data-testid="duplicate-cluster"]')[1].text()).toContain('Possible')
  })

  it('says when there is nothing to clean up', async () => {
    const { wrapper } = await mount([testExpense()])

    expect(wrapper.find('[data-testid="no-duplicates"]').exists()).toBe(true)
  })

  it('reports a delete that fails', async () => {
    const { wrapper } = await mount()
    await db.expenses.delete('dinner-a')

    await wrapper.find('[data-testid="resolve-duplicates"]').trigger('click')
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('That expense is not on this device.'))
  })
})
