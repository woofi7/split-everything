import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ExpenseFormView from '@/views/ExpenseFormView.vue'
import { db, resetDatabase } from '@/offline/db'
import { useGroupsStore } from '@/stores/groups'
import { useExpensesStore } from '@/stores/expenses'
import { useAuthStore } from '@/stores/auth'
import { SyncEngine } from '@/offline/syncEngine'
import { today } from '@/domain/lastExpenseDate'
import { clearToasts, toasts } from '@/ui/toasts'
import { chooseOption, chosenValue, fakeApi, inBody, openSelect, optionsOf, textOf, waitFor } from '../support/viewHarness'
import { setApiClient } from '@/api/provider'

const groupId = 'group-1'
const alice = 'member-alice'
const bob = 'member-bob'

const push = vi.fn()
const replace = vi.fn()

let routeParams: Record<string, string> = {}

const routerBack = vi.hoisted(() => vi.fn())

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routeParams, query: {}, fullPath: '/add' }),
  useRouter: () => ({ push, replace, back: routerBack, resolve: (to: { params?: Record<string, string> }) => ({ fullPath: `/groups/${to.params?.groupId}/expenses/${to.params?.expenseId}` }) }),
  RouterLink: RouterLinkStub,
}))

const members = [
  {
    id: alice,
    userId: 'user-1',
    displayName: 'Alice',
    avatarUrl: null,
    role: 'Owner',
    status: 'Active',
    isPlaceholder: false,
    netBalance: 0,
  },
  {
    id: bob,
    userId: null,
    displayName: 'Bob',
    avatarUrl: null,
    role: 'Member',
    status: 'Active',
    isPlaceholder: true,
    netBalance: 0,
  },
]

const group = {
  id: groupId,
  name: 'Roommates',
  description: null,
  baseCurrency: 'CAD',
  iconName: null,
  colorHex: '#4f46e5',
  isArchived: false,
  lineageId: 'lineage-1',
  members,
  myNetBalance: 0,
  totalSpend: 0,
  expenseCount: 0,
  updatedAt: '2026-01-01T00:00:00Z',
}

function fakeSyncApi() {
  return {
    push: vi.fn(async (request: any) => ({
      accepted: request.operations.map((operation: any) => ({
        operationId: operation.operationId,
        entityId: operation.entityId,
        serverSeq: 1,
        vectorClock: operation.vectorClock,
      })),
      conflicts: [],
      rejected: [],
      groupCursors: {},
    })),
    pull: vi.fn(async () => ({ entries: [], groupCursors: {}, snapshots: [], hasMore: false })),
    acknowledge: vi.fn(async () => {}),
  }
}

async function mountView() {
  setActivePinia(createPinia())
  clearToasts()
  await resetDatabase()
  await db.groups.put(group)

  const auth = useAuthStore()
  auth.user = {
    id: 'user-1',
    email: 'alice@example.com',
    displayName: 'Alice',
    avatarUrl: null,
    defaultCurrency: 'CAD',
    prefersLightTheme: false,
  } as never

  const groups = useGroupsStore()
  const patch = vi.fn(async (_path: string, body: any) => ({
    ...groupOverrides,
    ...group,
    defaultSplitType: body.defaultSplitType,
    defaultSplitValues: Object.keys(body.defaultSplitValues ?? {}).length > 0
      ? body.defaultSplitValues
      : null,
  }))

  groups.attachApi({
    get: vi.fn(async (path: string) =>
      path === '/groups'
        ? [{ ...group, ...groupOverrides, memberCount: 2, lastActivityAt: null }]
        : { ...group, ...groupOverrides },
    ),
    post: vi.fn(),
    patch,
    delete: vi.fn(),
  } as never)
  groupsPatch = patch

  const expenses = useExpensesStore()
  expenses.attachSync(new SyncEngine(fakeSyncApi(), () => false))

  const wrapper = mount(ExpenseFormView, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })

  await settle()

  return { wrapper, expenses, groups }
}

let groupOverrides: Record<string, unknown> = {}
let groupsPatch: ReturnType<typeof vi.fn> | null = null

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('ExpenseFormView', () => {
  beforeEach(() => {
    routeParams = {}
    groupOverrides = {}
    push.mockClear()
    replace.mockClear()
  })

  it('preselects the only group and everyone in it', async () => {
    const { wrapper } = await mountView()

    const checkboxes = wrapper.findAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes.every((box) => (box.element as HTMLInputElement).checked)).toBe(true)
  })

  it('previews the split as the amount is typed', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()

    expect(wrapper.text()).toContain('30.00')
  })

  it('updates the preview when someone is removed from the split', async () => {
    const { wrapper } = await mountView()
    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()

    await wrapper.findAll('input[type="checkbox"]')[1].setValue(false)
    await settle()

    expect(wrapper.text()).toContain('60.00')
  })

  it('keeps the save button disabled until the split is valid', async () => {
    const { wrapper } = await mountView()

    const submit = wrapper.find('button[type="submit"]')
    expect(submit.attributes('disabled')).toBeDefined()

    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()

    expect(submit.attributes('disabled')).toBeUndefined()
  })

  it('saves the expense locally and returns to the group', async () => {
    const { wrapper, expenses } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries')
    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()

    await wrapper.find('form').trigger('submit')
    await settle()

    expect(expenses.forGroup(groupId)).toHaveLength(1)
    expect(expenses.forGroup(groupId)[0].description).toBe('Groceries')

    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith({
        name: 'group',
        params: { groupId },
        query: {
          month: expect.stringMatching(/^\d{4}-\d{2}-01$/),
          added: expect.any(String),
        },
      }),
    )
  })

  it('queues the expense rather than waiting on the network', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries')
    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()
    await wrapper.find('form').trigger('submit')
    await settle()

    expect(await db.outbox.count()).toBe(1)
  })

  it('does not show a saved-on-this-device note', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.text()).not.toContain('Saved on this device')
  })

  it('puts who paid on the left and the country on the right', async () => {
    groupOverrides = { optionalFields: ['country'] }
    const { wrapper } = await mountView()
    const html = wrapper.html()
    const paidBy = html.indexOf('Who paid')
    const country = html.indexOf('Country')

    expect(paidBy).toBeGreaterThan(-1)
    expect(country).toBeGreaterThan(paidBy)
  })

  it('explains an unbalanced percentage split instead of just refusing', async () => {
    const { wrapper } = await mountView()
    await wrapper.find('input[inputmode="decimal"]').setValue('60')

    const percentageButton = wrapper
      .findAll('button[type="button"]')
      .find((button) => button.text() === 'Percent')
    await percentageButton!.trigger('click')
    await settle()

    const inputs = wrapper.findAll('input[type="number"]')
    await inputs[0].setValue(40)
    await inputs[1].setValue(40)
    await settle()

    expect(wrapper.text()).toContain('100')
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
  })

  it('accepts a valid percentage split', async () => {
    const { wrapper, expenses } = await mountView()
    await wrapper.find('input[placeholder="Groceries"]').setValue('Rent')
    await wrapper.find('input[inputmode="decimal"]').setValue('100')

    const percentageButton = wrapper
      .findAll('button[type="button"]')
      .find((button) => button.text() === 'Percent')
    await percentageButton!.trigger('click')
    await settle()

    const inputs = wrapper.findAll('input[type="number"]')
    await inputs[0].setValue(30)
    await inputs[1].setValue(70)
    await settle()

    await wrapper.find('form').trigger('submit')
    await settle()

    const stored = expenses.forGroup(groupId)[0]
    expect(stored.splits.find((split) => split.memberId === bob)?.amount).toBe(70)
  })

  it('reads a comma decimal separator', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[inputmode="decimal"]').setValue('12,50')
    await settle()

    expect(wrapper.text()).toContain('6.25')
  })
})

describe('ExpenseFormView with several payers', () => {
  beforeEach(async () => {
    await resetDatabase()
    setActivePinia(createPinia())
    push.mockClear()
    replace.mockClear()
    routeParams = { groupId }
  })

  async function shareBetween(
    wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'],
    amounts: string[],
  ) {
    await wrapper.find('[data-testid="share-payment"]').trigger('click')
    await settle()

    const rows = wrapper.findAll('[data-testid="payer-amount"]')
    for (const [index, value] of amounts.entries()) await rows[index].setValue(value)
    await settle()
  }

  it('offers to split the payment between people', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="share-payment"]').exists()).toBe(true)
  })

  it('starts with a row for each of two people', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('[data-testid="share-payment"]').trigger('click')
    await settle()

    expect(wrapper.findAll('[data-testid="payer-row"]')).toHaveLength(2)
  })

  it('totals what each person put in rather than asking for the total', async () => {
    const { wrapper } = await mountView()

    await shareBetween(wrapper, ['40', '25'])

    expect(wrapper.find('[data-testid="shared-total"]').text()).toContain('65.00')
    expect(wrapper.find('[data-testid="amount"]').exists()).toBe(false)
  })

  it('saves who paid what', async () => {
    const { wrapper, expenses } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Frying pans')
    await shareBetween(wrapper, ['40', '25'])

    await wrapper.find('form').trigger('submit')
    await settle()

    const saved = expenses.forGroup(groupId)[0]
    expect(saved.amount).toBe(65)
    expect(saved.payers).toEqual([
      { memberId: alice, amount: 40, amountInBaseCurrency: 40 },
      { memberId: bob, amount: 25, amountInBaseCurrency: 25 },
    ])
  })

  it('splits the total between the participants, not between the payers', async () => {
    const { wrapper, expenses } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Frying pans')
    await shareBetween(wrapper, ['40', '25'])
    await wrapper.find('form').trigger('submit')
    await settle()

    const saved = expenses.forGroup(groupId)[0]
    expect(saved.splits.map((split) => split.amount)).toEqual([32.5, 32.5])
  })

  it('goes back to a single payer without losing the total', async () => {
    const { wrapper } = await mountView()

    await shareBetween(wrapper, ['40', '25'])
    await wrapper.find('[data-testid="single-payer"]').trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="payer-row"]').exists()).toBe(false)
    expect((wrapper.find('[data-testid="amount"]').element as HTMLInputElement).value).toBe(
      '65.00',
    )
  })

  it('says so when only one row was filled in', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Frying pans')
    await shareBetween(wrapper, ['40'])
    await wrapper.find('form').trigger('submit')
    await settle()

    expect(textOf(wrapper)).toContain('Say what each person paid')
  })
})

describe('ExpenseFormView editing an expense', () => {
  const existing = {
    id: 'expense-1',
    groupId,
    paidByMemberId: bob,
    description: 'Groceries at Metro',
    amount: 84.32,
    currency: 'CAD',
    amountInBaseCurrency: 84.32,
    exchangeRate: 1,
    spentAt: '2026-03-14T12:00:00.000Z',
    splitType: 'Shares' as const,
    receiptId: null,
    notes: null,
    splits: [
      { memberId: alice, amount: 56.21, amountInBaseCurrency: 56.21, inputValue: 2 },
      { memberId: bob, amount: 28.11, amountInBaseCurrency: 28.11, inputValue: 1 },
    ],
    items: [],
    revision: 1,
    isDeleted: false,
    vectorClock: {},
    serverSeq: 1,
    pending: false,
  }

  beforeEach(() => {
    push.mockClear()
    replace.mockClear()
    routeParams = { groupId, expenseId: 'expense-1' }
  })

  async function mountEdit() {
    setActivePinia(createPinia())
    await resetDatabase()
    await db.groups.put(group)
    await db.expenses.put(existing)

    const auth = useAuthStore()
    auth.user = {
      id: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      avatarUrl: null,
      defaultCurrency: 'CAD',
      prefersLightTheme: false,
    } as never

    const groups = useGroupsStore()
    groups.attachApi({
      get: vi.fn(async (path: string) =>
        path === '/groups' ? [{ ...group, memberCount: 2, lastActivityAt: null }] : group,
      ),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    } as never)

    const expenses = useExpensesStore()
    expenses.attachSync(new SyncEngine(fakeSyncApi(), () => false))

    const wrapper = mount(ExpenseFormView, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    await settle()

    return { wrapper, expenses }
  }

  it('reopens an expense several people paid for with its rows filled in', async () => {
    setActivePinia(createPinia())
    await resetDatabase()
    await db.groups.put(group)
    await db.expenses.put({
      ...existing,
      amount: 65,
      amountInBaseCurrency: 65,
      splitType: 'Equal' as const,
      splits: [
        { memberId: alice, amount: 32.5, amountInBaseCurrency: 32.5, inputValue: null },
        { memberId: bob, amount: 32.5, amountInBaseCurrency: 32.5, inputValue: null },
      ],
      payers: [
        { memberId: alice, amount: 40, amountInBaseCurrency: 40 },
        { memberId: bob, amount: 25, amountInBaseCurrency: 25 },
      ],
    })

    const auth = useAuthStore()
    auth.user = {
      id: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      avatarUrl: null,
      defaultCurrency: 'CAD',
      prefersLightTheme: false,
    } as never

    const groups = useGroupsStore()
    groups.attachApi({
      get: vi.fn(async (path: string) =>
        path === '/groups' ? [{ ...group, memberCount: 2, lastActivityAt: null }] : group,
      ),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    } as never)

    const expenses = useExpensesStore()
    expenses.attachSync(new SyncEngine(fakeSyncApi(), () => false))

    const wrapper = mount(ExpenseFormView, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    await settle()

    expect(wrapper.findAll('[data-testid="payer-row"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="shared-total"]').text()).toContain('65.00')
  })

  it('says it is editing rather than adding', async () => {
    const { wrapper } = await mountEdit()

    expect(wrapper.find('h1').text()).toBe('Edit expense')
  })

  it('fills the form from the expense', async () => {
    const { wrapper } = await mountEdit()

    expect((wrapper.find('input[placeholder="Groceries"]').element as HTMLInputElement).value)
      .toBe('Groceries at Metro')
    expect((wrapper.find('input[inputmode="decimal"]').element as HTMLInputElement).value)
      .toBe('84.32')
    expect((wrapper.find('input[type="date"]').element as HTMLInputElement).value)
      .toBe('2026-03-14')
  })

  it('keeps an uneven split someone set by hand', async () => {
    const { wrapper } = await mountEdit()

    const selected = wrapper
      .findAll('button')
      .filter((button) => button.classes().includes('btn-primary'))
      .map((button) => button.text())

    expect(selected).toContain('Shares')

    expect(wrapper.findAll('input[inputmode="decimal"]').length).toBe(3)
  })

  it('keeps who paid', async () => {
    const { wrapper } = await mountEdit()

    expect(chosenValue(wrapper, 'paid-by')).toBe(bob)
  })

  it('does not offer to move the expense to another group', async () => {
    const { wrapper } = await mountEdit()

    expect(textOf(wrapper)).not.toContain('Group')
  })

  it('saves the change and returns to the expense', async () => {
    const { wrapper, expenses } = await mountEdit()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries at IGA')
    await wrapper.find('form').trigger('submit')
    await waitFor(() => replace.mock.calls.length > 0)

    expect(expenses.expenses.find((e) => e.id === 'expense-1')?.description)
      .toBe('Groceries at IGA')
    expect(replace).toHaveBeenCalledWith({
      name: 'expense',
      params: { groupId, expenseId: 'expense-1' },
    })
  })

  it('steps back to the expense it was opened from, so the next back reaches the list', async () => {
    window.history.replaceState({ back: `/groups/${groupId}/expenses/expense-1` }, '')
    routerBack.mockClear()
    const { wrapper } = await mountEdit()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries at IGA')
    await wrapper.find('form').trigger('submit')
    await waitFor(() => routerBack.mock.calls.length > 0)

    expect(replace).not.toHaveBeenCalled()
    window.history.replaceState(null, '')
  })

  it('bumps the revision, so the change is on the record', async () => {
    const { wrapper, expenses } = await mountEdit()

    await wrapper.find('input[inputmode="decimal"]').setValue('90.00')
    await wrapper.find('form').trigger('submit')
    await waitFor(() => replace.mock.calls.length > 0)

    expect(expenses.expenses.find((e) => e.id === 'expense-1')?.revision).toBe(2)
  })

  it('queues the change so it works offline', async () => {
    const { wrapper } = await mountEdit()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Something else')
    await wrapper.find('form').trigger('submit')
    await waitFor(async () => (await db.outbox.count()) > 0)

    const queued = await db.outbox.toArray()
    expect(queued).toHaveLength(1)
    expect(queued[0].operation).toBe('Update')
  })

  it('offers a way back to the expense', async () => {
    const { wrapper } = await mountEdit()

    expect(wrapper.find('[data-testid="back"]').exists()).toBe(true)
  })

  it('offers a way back when adding too, as the payment form does', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="back"]').exists()).toBe(true)
  })

  it('says so when the expense is not on this device', async () => {
    setActivePinia(createPinia())
    await resetDatabase()
    await db.groups.put(group)

    const auth = useAuthStore()
    auth.user = { id: 'user-1', email: 'a@b.c', displayName: 'Alice', avatarUrl: null, defaultCurrency: 'CAD', prefersLightTheme: false } as never

    const groups = useGroupsStore()
    groups.attachApi({ get: vi.fn(async () => group), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } as never)
    useExpensesStore().attachSync(new SyncEngine(fakeSyncApi(), () => false))

    const wrapper = mount(ExpenseFormView, { global: { stubs: { RouterLink: RouterLinkStub } } })
    await settle()

    expect(textOf(wrapper)).toContain('not on this device')
  })
})

describe('ExpenseFormView fits one screen', () => {
  beforeEach(() => {
    routeParams = {}
    push.mockClear()
    replace.mockClear()
  })

  it('asks for six things and no more', async () => {
    const { wrapper } = await mountView()

    const fields = wrapper.findAll('input:not([type="checkbox"]), button[aria-haspopup="listbox"]:not([data-testid="currency"])')
    expect(fields.length).toBeLessThanOrEqual(6)
  })

  it('asks which group', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="group"]').exists()).toBe(true)
    expect(textOf(wrapper)).toContain('Roommates')
  })

  it('does not ask for a category', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="category"]').exists()).toBe(false)
    expect(textOf(wrapper)).not.toContain('Category')
  })

  it('does not change which group an expense is in with a dropdown while editing', async () => {
    routeParams = { groupId, expenseId: 'expense-1' }
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="group"]').exists()).toBe(false)
  })

  it('shows each share on the person rather than in a section below', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()

    const chips = wrapper.findAll('fieldset li')
    expect(chips).toHaveLength(2)
    expect(chips[0].text()).toContain('30.00')
  })

  it('keeps the save button reachable however many people are in the group', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('button[type="submit"]').classes()).toContain('sticky')
  })

  it('fits the four split types on one row', async () => {
    const { wrapper } = await mountView()

    const labels = wrapper
      .findAll('fieldset button[type="button"]')
      .map((button) => button.text())

    expect(labels).toEqual(['Equally', 'Percent', 'Shares', 'Exact'])
    for (const label of labels) expect(label.length).toBeLessThanOrEqual(7)
  })
})

describe('ExpenseFormView switching split type', () => {
  beforeEach(() => {
    routeParams = {}
    push.mockClear()
    replace.mockClear()
  })

  async function withAmount(value: string) {
    const mounted = await mountView()
    await mounted.wrapper.find('input[inputmode="decimal"]').setValue(value)
    await settle()
    return mounted
  }

  const pick = async (wrapper: { findAll: (s: string) => any[] }, label: string) => {
    const button = wrapper.findAll('button[type="button"]').find((b: any) => b.text() === label)
    await button!.trigger('click')
  }

  const shareInputs = (wrapper: { findAll: (s: string) => any[] }) =>
    wrapper.findAll('input[type="number"]').map((input: any) => (input.element as HTMLInputElement).value)

  it('fills the percentages from an equal split', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Percent')
    await settle()

    expect(shareInputs(wrapper)).toEqual(['50', '50'])
  })

  it('fills the exact amounts from an equal split', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Exact')
    await settle()

    expect(shareInputs(wrapper)).toEqual(['30', '30'])
  })

  it('keeps an uneven division across a change of type', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Percent')
    await settle()

    const inputs = wrapper.findAll('input[type="number"]')
    await inputs[0].setValue(70)
    await inputs[1].setValue(30)
    await settle()

    await pick(wrapper, 'Exact')
    await settle()

    expect(shareInputs(wrapper)).toEqual(['42', '18'])
  })

  it('leaves the split valid straight after switching', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Percent')
    await settle()

    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('shows what each person owes as well as the percentage', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Percent')
    await settle()

    expect(shareInputs(wrapper)).toEqual(['50', '50'])
    expect(wrapper.text()).toContain('30.00')
  })

  it('clears the values when going back to equal', async () => {
    const { wrapper } = await withAmount('60')

    await pick(wrapper, 'Exact')
    await settle()
    await pick(wrapper, 'Equally')
    await settle()

    expect(wrapper.findAll('input[type="number"]')).toHaveLength(0)
    expect(wrapper.text()).toContain('30.00')
  })

  it('does not fall over with no amount typed yet', async () => {
    const { wrapper } = await mountView()

    await pick(wrapper, 'Percent')
    await settle()

    expect(shareInputs(wrapper)).toEqual(['', ''])
  })

  it('saves what the carried values describe', async () => {
    const { wrapper, expenses } = await withAmount('60')

    await wrapper.find('input[placeholder="Groceries"]').setValue('Dinner')
    await pick(wrapper, 'Percent')
    await settle()
    await wrapper.find('form').trigger('submit')
    await waitFor(() => expenses.forGroup(groupId).length > 0)

    const saved = expenses.forGroup(groupId)[0]
    expect(saved.splitType).toBe('Percentage')
    expect(saved.splits.map((split) => split.amount)).toEqual([30, 30])
  })
})

describe('ExpenseFormView group default split', () => {
  beforeEach(() => {
    routeParams = {}
    groupOverrides = {}
    push.mockClear()
    replace.mockClear()
  })

  const shareInputs = (wrapper: { findAll: (s: string) => any[] }) =>
    wrapper.findAll('input[type="number"]').map((input: any) => (input.element as HTMLInputElement).value)

  it('starts equal when the group has no default', async () => {
    const { wrapper } = await mountView()

    const selected = wrapper.findAll('button').filter((b) => b.classes().includes('btn-primary'))
    expect(selected.map((b) => b.text())).toContain('Equally')
  })

  it('starts on the split the group uses', async () => {
    groupOverrides = {
      defaultSplitType: 'Shares',
      defaultSplitValues: { [alice]: 2, [bob]: 1 },
    }

    const { wrapper } = await mountView()

    const selected = wrapper.findAll('button').filter((b) => b.classes().includes('btn-primary'))
    expect(selected.map((b) => b.text())).toContain('Shares')
    expect(shareInputs(wrapper)).toEqual(['2', '1'])
  })

  it('divides by that default without anything being typed', async () => {
    groupOverrides = {
      defaultSplitType: 'Shares',
      defaultSplitValues: { [alice]: 2, [bob]: 1 },
    }

    const { wrapper } = await mountView()
    await wrapper.find('input[inputmode="decimal"]').setValue('90')
    await settle()

    expect(wrapper.text()).toContain('60.00')
    expect(wrapper.text()).toContain('30.00')
  })

  it('ignores a stored weight for someone no longer in the group', async () => {
    groupOverrides = {
      defaultSplitType: 'Shares',
      defaultSplitValues: { [alice]: 2, 'member-who-left': 5 },
    }

    const { wrapper } = await mountView()
    await wrapper.find('input[inputmode="decimal"]').setValue('90')
    await settle()

    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('offers to record the split as the default once it differs', async () => {
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="make-default"]').exists()).toBe(false)

    const shares = wrapper.findAll('button[type="button"]').find((b) => b.text() === 'Shares')
    await shares!.trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="make-default"]').exists()).toBe(true)
  })

  it('records it when asked', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Rent')
    await wrapper.find('input[inputmode="decimal"]').setValue('90')
    const shares = wrapper.findAll('button[type="button"]').find((b) => b.text() === 'Shares')
    await shares!.trigger('click')
    await settle()

    await wrapper.find('[data-testid="make-default"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await waitFor(() => (groupsPatch?.mock.calls.length ?? 0) > 0)

    const [path, body] = groupsPatch!.mock.calls[0]
    expect(path).toBe(`/groups/${groupId}`)
    expect(body.defaultSplitType).toBe('Shares')
  })

  it('leaves the group alone when not asked', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Rent')
    await wrapper.find('input[inputmode="decimal"]').setValue('90')
    const shares = wrapper.findAll('button[type="button"]').find((b) => b.text() === 'Shares')
    await shares!.trigger('click')
    await settle()

    await wrapper.find('form').trigger('submit')
    await settle()

    expect(groupsPatch).not.toHaveBeenCalled()
  })

  it('still saves the expense when recording the default fails', async () => {
    const { wrapper, expenses } = await mountView()
    groupsPatch!.mockRejectedValue(new Error('Only an admin can change that.'))

    await wrapper.find('input[placeholder="Groceries"]').setValue('Rent')
    await wrapper.find('input[inputmode="decimal"]').setValue('90')
    const shares = wrapper.findAll('button[type="button"]').find((b) => b.text() === 'Shares')
    await shares!.trigger('click')
    await settle()
    await wrapper.find('[data-testid="make-default"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await waitFor(() => expenses.forGroup(groupId).length > 0)

    expect(expenses.forGroup(groupId)).toHaveLength(1)
    expect(textOf(wrapper)).toContain('group default could not be changed')
  })
})

describe('ExpenseFormView remembering the date', () => {
  beforeEach(() => {
    routeParams = {}
    localStorage.clear()
    push.mockClear()
    replace.mockClear()
  })

  const dateField = (wrapper: Awaited<ReturnType<typeof mountView>>['wrapper']) =>
    wrapper.find('input[type="date"]')

  const rememberForToday = (date: string) =>
    localStorage.setItem(
      'split-everything.last-expense-date',
      JSON.stringify({ date, usedOn: today() }),
    )

  it('starts on today when nothing has been added on this device', async () => {
    const { wrapper } = await mountView()

    expect((dateField(wrapper).element as HTMLInputElement).value).toBe(today())
  })

  it('starts on the date the last expense used', async () => {
    rememberForToday('2026-03-14')

    const { wrapper } = await mountView()

    expect((dateField(wrapper).element as HTMLInputElement).value).toBe('2026-03-14')
  })

  it('says so, and offers one tap back to today', async () => {
    rememberForToday('2026-03-14')
    const { wrapper } = await mountView()

    const back = wrapper.find('[data-testid="use-today"]')
    expect(back.exists()).toBe(true)

    await back.trigger('click')
    await settle()

    expect((dateField(wrapper).element as HTMLInputElement).value).toBe(today())
    expect(wrapper.find('[data-testid="use-today"]').exists()).toBe(false)
  })

  it('starts on whoever paid the last expense added today in that group', async () => {
    const first = await mountView()

    await first.wrapper.find('input[placeholder="Groceries"]').setValue('Groceries')
    await first.wrapper.find('input[inputmode="decimal"]').setValue('60')
    await chooseOption(first.wrapper, 'paid-by', bob)
    await settle()
    await first.wrapper.find('form').trigger('submit')
    await waitFor(() => (localStorage.getItem('split-everything.last-expense-payer') ?? '').includes(bob))

    const { wrapper } = await mountView()

    expect(chosenValue(wrapper, 'paid-by')).toBe(bob)
  })

  it('remembers the date an expense was added on', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries')
    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await dateField(wrapper).setValue('2026-02-02')
    await settle()

    await wrapper.find('form').trigger('submit')

    await waitFor(
      () =>
        JSON.parse(localStorage.getItem('split-everything.last-expense-date') ?? '{}').date ===
        '2026-02-02',
    )
  })

  it('leaves it alone when an old expense is edited', async () => {
    rememberForToday('2026-03-14')

    setActivePinia(createPinia())
    await resetDatabase()
    await db.groups.put(group)
    await db.expenses.put({
      id: 'expense-1',
      groupId,
      paidByMemberId: alice,
      description: 'Rent',
      amount: 100,
      currency: 'CAD',
      amountInBaseCurrency: 100,
      exchangeRate: 1,
      spentAt: '2025-11-01T12:00:00.000Z',
      splitType: 'Equal' as const,
      receiptId: null,
      notes: null,
      splits: [
        { memberId: alice, amount: 50, amountInBaseCurrency: 50, inputValue: null },
        { memberId: bob, amount: 50, amountInBaseCurrency: 50, inputValue: null },
      ],
      items: [],
      revision: 1,
      isDeleted: false,
      vectorClock: {},
      serverSeq: 1,
      pending: false,
    })
    routeParams = { groupId, expenseId: 'expense-1' }

    const auth = useAuthStore()
    auth.user = { id: 'user-1', displayName: 'Alice', defaultCurrency: 'CAD' } as never

    const groups = useGroupsStore()
    groups.attachApi({
      get: vi.fn(async (path: string) =>
        path === '/groups' ? [{ ...group, memberCount: 2, lastActivityAt: null }] : group,
      ),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    } as never)
    useExpensesStore().attachSync(new SyncEngine(fakeSyncApi(), () => false))

    const wrapper = mount(ExpenseFormView, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    await settle()

    expect((wrapper.find('input[type="date"]').element as HTMLInputElement).value).toBe(
      '2025-11-01',
    )
    expect(wrapper.find('[data-testid="use-today"]').exists()).toBe(false)

    await wrapper.find('form').trigger('submit')

    await waitFor(() => replace.mock.calls.length > 0)
    expect(JSON.parse(localStorage.getItem('split-everything.last-expense-date')!).date).toBe(
      '2026-03-14',
    )
  })

  it('says which day it is carrying over, in words, and marks the field', async () => {
    rememberForToday('2026-03-14')
    const { wrapper } = await mountView()

    expect(wrapper.text()).toContain('March 14')
    expect(wrapper.find('[data-testid="spent-at"]').attributes('style')).toContain('--accent-text')

    await wrapper.find('[data-testid="use-today"]').trigger('click')
    await settle(1)

    expect(wrapper.text()).toContain('Date')
    expect(wrapper.find('[data-testid="spent-at"]').attributes('style')).toContain('--border')
  })

  it('lands on the month the expense went into, not the month the list opens on', async () => {
    rememberForToday('2026-03-14')
    const { wrapper } = await mountView()

    await wrapper.find('input[placeholder="Groceries"]').setValue('Groceries')
    await wrapper.find('input[inputmode="decimal"]').setValue('60')
    await settle()
    await wrapper.find('form').trigger('submit')

    await waitFor(() =>
      replace.mock.calls.some(([to]) => to.query?.month === '2026-03-01' && to.query?.added),
    )
  })
})

describe('ExpenseFormView moving an expense to another group', () => {
  const otherGroupId = 'group-2'
  const carol = 'member-carol'

  const otherGroup = {
    ...group,
    id: otherGroupId,
    name: 'Ski trip',
    lineageId: 'lineage-2',
    members: [
      {
        id: 'member-alice-trip',
        userId: 'user-1',
        displayName: 'Alice',
        avatarUrl: null,
        role: 'Owner',
        status: 'Active',
        isPlaceholder: false,
        netBalance: 0,
      },
      {
        id: carol,
        userId: null,
        displayName: 'Carol',
        avatarUrl: null,
        role: 'Member',
        status: 'Active',
        isPlaceholder: true,
        netBalance: 0,
      },
    ],
  }

  const existing = {
    id: 'expense-1',
    groupId,
    paidByMemberId: alice,
    description: 'Lift pass',
    amount: 60,
    currency: 'CAD',
    amountInBaseCurrency: 60,
    exchangeRate: 1,
    spentAt: '2026-03-14T12:00:00.000Z',
    splitType: 'Equal' as const,
    receiptId: null,
    notes: null,
    splits: [
      { memberId: alice, amount: 30, amountInBaseCurrency: 30, inputValue: null },
      { memberId: bob, amount: 30, amountInBaseCurrency: 30, inputValue: null },
    ],
    items: [],
    revision: 1,
    isDeleted: false,
    vectorClock: {},
    serverSeq: 1,
    pending: false,
  }

  beforeEach(() => {
    localStorage.clear()
    push.mockClear()
    replace.mockClear()
    routeParams = { groupId, expenseId: 'expense-1' }
  })

  async function mountMove(others: Array<Record<string, unknown>> = [otherGroup]) {
    setActivePinia(createPinia())
    await resetDatabase()
    await db.groups.put(group)
    for (const other of others) await db.groups.put(other as never)
    await db.expenses.put(existing)

    const auth = useAuthStore()
    auth.user = { id: 'user-1', displayName: 'Alice', defaultCurrency: 'CAD' } as never

    const known = [group, ...others]
    const groups = useGroupsStore()
    groups.attachApi({
      get: vi.fn(async (path: string) =>
        path === '/groups'
          ? known.map((one) => ({ ...one, memberCount: 2, lastActivityAt: null }))
          : known.find((one) => path.endsWith(one.id as string)),
      ),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    } as never)

    const post = vi.fn(async () => ({}))
    const expenses = useExpensesStore()
    expenses.attachSync(new SyncEngine(fakeSyncApi(), () => false))
    expenses.attachApi({ post } as never)

    const wrapper = mount(ExpenseFormView, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    await settle()

    return { wrapper, expenses, post }
  }

  it('offers the move only once the expense exists', async () => {
    routeParams = {}
    const { wrapper } = await mountView()

    expect(wrapper.find('[data-testid="move-open"]').exists()).toBe(false)
  })

  it('offers to move an expense being edited', async () => {
    const { wrapper } = await mountMove()

    expect(wrapper.find('[data-testid="move-open"]').exists()).toBe(true)
  })

  it('lists the groups it could go to', async () => {
    const { wrapper } = await mountMove()

    await wrapper.find('[data-testid="move-open"]').trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="move-target"]').text()).toContain('Choose a group')
    await openSelect(wrapper, 'move-target')
    expect(optionsOf('move-target', wrapper).map((option) => option.text())).toEqual(['Ski trip'])
  })

  it('leaves out a group kept in another currency', async () => {
    const { wrapper } = await mountMove([{ ...otherGroup, baseCurrency: 'EUR' }])

    expect(wrapper.text()).toContain('no other group in CAD')
    expect(wrapper.find('[data-testid="move-open"]').exists()).toBe(false)
  })

  it('asks who the people it cannot match are in the other group', async () => {
    const { wrapper } = await mountMove()

    await wrapper.find('[data-testid="move-open"]').trigger('click')
    await settle()
    await chooseOption(wrapper, 'move-target', otherGroupId)
    await settle()

    const rows = wrapper.findAll('[data-testid="move-mapping"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Bob')

    expect(wrapper.find('[data-testid="move-confirm"]').attributes('disabled')).toBeDefined()
  })

  it('moves the expense once every person is accounted for', async () => {
    const { wrapper, post } = await mountMove()

    await wrapper.find('[data-testid="move-open"]').trigger('click')
    await settle()
    await chooseOption(wrapper, 'move-target', otherGroupId)
    await settle()
    await chooseOption(wrapper, `move-mapping-${bob}`, carol)
    await settle()

    await wrapper.find('[data-testid="move-confirm"]').trigger('click')
    await settle()

    expect(post).toHaveBeenCalledWith('/expenses/expense-1/transfer', {
      targetGroupId: otherGroupId,
      memberMapping: { [bob]: carol },
    })

    await waitFor(() =>
      replace.mock.calls.some(
        ([to]) =>
          to.name === 'expense' &&
          to.params.groupId === otherGroupId &&
          to.params.expenseId === 'expense-1',
      ),
    )
  })

  it('says what went wrong rather than looking like it worked', async () => {
    const { wrapper, expenses } = await mountMove()
    vi.spyOn(expenses, 'transfer').mockRejectedValue(
      new Error('Both groups must share a base currency.'),
    )

    await wrapper.find('[data-testid="move-open"]').trigger('click')
    await settle()
    await chooseOption(wrapper, 'move-target', otherGroupId)
    await settle()
    await chooseOption(wrapper, `move-mapping-${bob}`, carol)
    await settle()
    await wrapper.find('[data-testid="move-confirm"]').trigger('click')
    await settle()

    expect(toasts.value.map((toast) => toast.text).join(' '))
      .toContain('Both groups must share a base currency.')
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('ExpenseFormView currency', () => {
  beforeEach(() => {
    routeParams = {}
    groupOverrides = {}
    push.mockClear()
    replace.mockClear()
    localStorage.clear()
    setApiClient(null)
  })

  async function addInEuros(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper']) {
    await wrapper.find('input[placeholder="Groceries"]').setValue('Dinner')
    await wrapper.find('input[inputmode="decimal"]').setValue('100')
    await pickCurrency(wrapper, 'EUR')
  }

  async function pickCurrency(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'], code: string) {
    await chooseOption(wrapper, 'currency', code)
    await settle()
  }

  it('starts in the group currency, shown inside the amount field', async () => {
    const { wrapper } = await mountView()

    expect(chosenValue(wrapper, 'currency')).toBe('CAD')
    expect(wrapper.find('[data-testid="conversion"]').exists()).toBe(false)
  })

  it('previews the amount in the group currency at the rate of the day', async () => {
    const api = fakeApi({ '/currency/rate': { rate: 1.5 } })
    setApiClient(api as never)
    const { wrapper } = await mountView()

    await addInEuros(wrapper)

    expect(api.get).toHaveBeenCalledWith('/currency/rate', { from: 'EUR', to: 'CAD', date: today() })
    const preview = wrapper.find('[data-testid="conversion"]').text()
    expect(preview).toContain('150.00')
    expect(preview).toContain('1.5000')
  })

  it('saves the original amount with its conversion', async () => {
    setApiClient(fakeApi({ '/currency/rate': { rate: 1.5 } }) as never)
    const { wrapper, expenses } = await mountView()

    await addInEuros(wrapper)
    await wrapper.find('form').trigger('submit')
    await settle()

    const saved = expenses.forGroup(groupId)[0]
    expect(saved.amount).toBe(100)
    expect(saved.currency).toBe('EUR')
    expect(saved.exchangeRate).toBe(1.5)
    expect(saved.amountInBaseCurrency).toBe(150)
    expect(saved.rateIsEstimate).toBe(false)
  })

  it('offline with no known rate, saves at par as an estimate', async () => {
    const { wrapper, expenses } = await mountView()

    await addInEuros(wrapper)
    await wrapper.find('form').trigger('submit')
    await settle()

    const saved = expenses.forGroup(groupId)[0]
    expect(saved.exchangeRate).toBe(1)
    expect(saved.rateIsEstimate).toBe(true)
  })

  it('remembers the currency for the next expense in the group', async () => {
    setApiClient(fakeApi({ '/currency/rate': { rate: 1.5 } }) as never)
    const first = await mountView()
    await addInEuros(first.wrapper)
    await first.wrapper.find('form').trigger('submit')
    await settle()
    first.wrapper.unmount()

    const { wrapper } = await mountView()

    expect(chosenValue(wrapper, 'currency')).toBe('EUR')
  })

  it('finds a currency by its name', async () => {
    const { wrapper } = await mountView()

    await wrapper.find('[data-testid="currency"]').trigger('click')
    await settle()
    await inBody('[data-testid="currency-search"]', wrapper).setValue('yen')
    await settle()

    expect(optionsOf('currency', wrapper)[0].attributes('data-value')).toBe('JPY')

    await inBody('[data-testid="currency-search"]', wrapper).trigger('keydown', { key: 'Enter' })
    await settle()

    expect(chosenValue(wrapper, 'currency')).toBe('JPY')
    expect(inBody('[data-testid="currency-search"]', wrapper).exists()).toBe(false)
  })

  describe('an amount too long for the field', () => {
    function pretendTooWide() {
      const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500)
      const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
      return () => {
        scroll.mockRestore()
        client.mockRestore()
      }
    }

    it('shrinks the font, then shows it in k and m once typed', async () => {
      const restore = pretendTooWide()
      try {
        const { wrapper } = await mountView()
        const input = wrapper.find('[data-testid="amount"]')

        await input.trigger('focus')
        await input.setValue('1500000')
        await settle()
        expect(wrapper.find('[data-testid="amount-compact"]').exists()).toBe(false)
        expect((input.element as HTMLInputElement).style.fontSize).toBe('16px')

        await input.trigger('blur')
        await settle()
        expect(wrapper.find('[data-testid="amount-compact"]').text()).toBe('1.5m')

        await input.trigger('focus')
        await settle()
        expect(wrapper.find('[data-testid="amount-compact"]').exists()).toBe(false)
      } finally {
        restore()
      }
    })

    it('keeps the full number while it fits', async () => {
      const { wrapper } = await mountView()

      await wrapper.find('[data-testid="amount"]').setValue('1500000')
      await wrapper.find('[data-testid="amount"]').trigger('blur')
      await settle()

      expect(wrapper.find('[data-testid="amount-compact"]').exists()).toBe(false)
    })
  })
})
