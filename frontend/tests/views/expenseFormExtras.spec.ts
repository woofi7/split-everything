import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import ExpenseFormView from '@/views/ExpenseFormView.vue'
import { db } from '@/offline/db'
import { ALICE, GROUP_ID, chooseOption, fakeApi, listOptions, mountView, settle, testExpense, testGroup } from '../support/viewHarness'

let routeParams: Record<string, string> = {}
const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routeParams, query: {}, fullPath: '/add' }),
  useRouter: () => ({ push: vi.fn(), replace }),
  RouterLink: RouterLinkStub,
}))

const withCountry = testGroup({ optionalFields: ['country'] })

const mountForm = (group = withCountry, expenses: ReturnType<typeof testExpense>[] = []) =>
  mountView(ExpenseFormView, { api: fakeApi({ '/groups': () => group }), groups: [group], expenses })

beforeEach(() => {
  routeParams = { groupId: GROUP_ID }
  replace.mockClear()
})

async function fillAndSave(wrapper: Awaited<ReturnType<typeof mountForm>>['wrapper']) {
  await wrapper.find('input[placeholder="Groceries"]').setValue('Street food')
  await wrapper.find('input[inputmode="decimal"]').setValue('12')
  await settle()
  await wrapper.find('form').trigger('submit')
  await settle()
}

describe('the country field', () => {
  it('stays hidden until the group turns it on', async () => {
    const { wrapper } = await mountForm(testGroup())

    expect(wrapper.find('[data-testid="country"]').exists()).toBe(false)
  })

  it('starts on the country used last in the group, suggests the group countries, and saves the choice', async () => {
    const { wrapper, expensesStore } = await mountForm(withCountry, [
      testExpense({ id: 'old', spentAt: '2026-01-01T12:00:00Z', countryCode: 'VN' }),
      testExpense({ id: 'new', spentAt: '2026-02-01T12:00:00Z', countryCode: 'TH' }),
    ])

    expect(wrapper.find('[data-testid="country"]').attributes('data-value')).toBe('TH')

    const options = await listOptions(wrapper, 'country')
    expect(options.slice(0, 3).map((option) => option.value)).toEqual(['', 'TH', 'VN'])
    expect(options.find((option) => option.value === 'FR')?.text).toContain('France')

    await chooseOption(wrapper, 'country', 'JP')
    await fillAndSave(wrapper)

    const saved = expensesStore.forGroup(GROUP_ID).find((expense) => expense.description === 'Street food')
    expect(saved?.countryCode).toBe('JP')
  })

  it('keeps the country of the expense being edited', async () => {
    routeParams = { groupId: GROUP_ID, expenseId: 'expense-1' }
    const { wrapper } = await mountForm(withCountry, [testExpense({ countryCode: 'VN' })])
    await settle()

    expect(wrapper.find('[data-testid="country"]').attributes('data-value')).toBe('VN')
  })
})

describe('the add screen', () => {
  it('offers to split a receipt item by item', async () => {
    const { wrapper } = await mountForm()

    const link = wrapper.findComponent('[data-testid="split-receipt"]' as never) as never as { props: (name: string) => unknown }
    expect(link.props('to')).toEqual({ name: 'receipt-expense', params: { groupId: GROUP_ID } })
  })

  it('only offers to change the group default to an owner or an admin', async () => {
    const asMember = testGroup({
      members: testGroup().members.map((member) => (member.id === ALICE ? { ...member, role: 'Member' } : member)),
    })
    const { wrapper } = await mountForm(asMember)

    const shares = wrapper.findAll('button[type="button"]').find((button) => button.text() === 'Shares')
    await shares!.trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="make-default"]').exists()).toBe(false)
  })
})

describe('saving with the country field off', () => {
  it('leaves the country untouched', async () => {
    const { wrapper } = await mountForm(testGroup())
    await fillAndSave(wrapper)

    await vi.waitFor(async () => expect(await db.expenses.count()).toBe(1))
    expect((await db.expenses.toArray())[0].countryCode).toBeNull()
  })
})
