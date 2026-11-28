import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import ReceiptExpenseView from '@/views/ReceiptExpenseView.vue'
import { db } from '@/offline/db'
import { ALICE, BOB, GROUP_ID, fakeApi, mountView, settle, testGroup, textOf } from '../support/viewHarness'

const replace = vi.fn()
const readReceiptText = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: GROUP_ID }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace }),
  RouterLink: RouterLinkStub,
}))

vi.mock('@/import/receiptOcr', () => ({
  readReceiptText: (...args: unknown[]) => readReceiptText(...args),
}))

const RECEIPT = `LE PETIT BISTRO
2026-11-21 19:42
Burger 24.00
Salad 12.00
Tip 6.00
TOTAL 42.00`

beforeEach(() => {
  replace.mockClear()
  readReceiptText.mockReset()
  URL.createObjectURL = vi.fn(() => 'blob:photo')
  URL.revokeObjectURL = vi.fn()
})

async function takePhoto(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper']) {
  const input = wrapper.find('[data-testid="receipt-photo"]')
  Object.defineProperty(input.element, 'files', { value: [new File(['jpg'], 'receipt.jpg', { type: 'image/jpeg' })], configurable: true })
  await input.trigger('change')
  await settle()
}

const group = testGroup({ optionalFields: ['country'] })
const mount = (overrides: Record<string, unknown> = {}) =>
  mountView(ReceiptExpenseView, {
    api: fakeApi({ '/groups': () => group, '/receipts': () => ({ id: 'receipt-9' }), ...overrides }),
    groups: [group],
  })

describe('splitting a receipt', () => {
  it('reads the photo into items, tax and a total, and shares the tip by what each had', async () => {
    readReceiptText.mockImplementation(async (_file: Blob, onProgress: (progress: { stage: string; ratio: number }) => void) => {
      onProgress({ stage: 'Reading the receipt', ratio: 0.5 })
      return RECEIPT
    })
    const { wrapper } = await mount()
    await takePhoto(wrapper)

    expect((wrapper.find('[data-testid="receipt-description"]').element as HTMLInputElement).value).toBe('LE PETIT BISTRO')
    expect(wrapper.findAll('[data-testid="receipt-item"]')).toHaveLength(2)
    expect((wrapper.find('[data-testid="receipt-total"]').element as HTMLInputElement).value).toBe('42.00')

    const salad = wrapper.findAll('[data-testid="receipt-item"]')[1]
    await salad.findAll('button').find((button) => button.text() === 'Alice')!.trigger('click')
    await settle(1)

    const preview = wrapper.find('[data-testid="receipt-preview"]').text()
    expect(preview).toContain('Alice')
    expect(preview).toContain('14.00')
    expect(preview).toContain('28.00')
  })

  it('saves an itemized expense with its photo, items, extras and who paid', async () => {
    readReceiptText.mockResolvedValue(RECEIPT)
    const { wrapper, api } = await mount()
    await takePhoto(wrapper)

    await wrapper.find('[data-testid="receipt-save"]').trigger('click')
    await settle()

    await vi.waitFor(async () => expect(await db.expenses.count()).toBe(1))
    const [saved] = await db.expenses.toArray()
    expect(api.upload).toHaveBeenCalledWith('/receipts', expect.objectContaining({ file: expect.any(File) }))
    expect(saved).toEqual(expect.objectContaining({
      description: 'LE PETIT BISTRO',
      amount: 42,
      splitType: 'Itemized',
      receiptId: 'receipt-9',
      spentAt: '2026-11-21T12:00:00.000Z',
      notes: 'Tip: 6.00',
    }))
    expect(saved.items.map((item) => [item.description, item.amount, item.memberIds])).toEqual([
      ['Burger', 24, [ALICE, BOB]],
      ['Salad', 12, [ALICE, BOB]],
    ])
    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith(expect.objectContaining({ name: 'group', query: expect.objectContaining({ added: saved.id }) })),
    )
  })

  it('saves without the photo when it cannot be uploaded', async () => {
    readReceiptText.mockResolvedValue(RECEIPT)
    const { wrapper } = await mount({ '/receipts': () => { throw new Error('offline') } })
    await takePhoto(wrapper)

    await wrapper.find('[data-testid="receipt-save"]').trigger('click')
    await settle()

    await vi.waitFor(async () => expect(await db.expenses.count()).toBe(1))
    expect((await db.expenses.toArray())[0].receiptId).toBeNull()
    expect(textOf(wrapper)).toContain('Saved without the photo')
  })

  it('lets you type it in by hand, and says what is missing before saving', async () => {
    const { wrapper } = await mount()

    const byHand = wrapper.findAll('button').find((button) => button.text() === 'Type it in')
    await byHand!.trigger('click')
    await settle(1)

    expect(wrapper.find('[data-testid="receipt-save"]').attributes('disabled')).toBeDefined()
    expect(textOf(wrapper)).toContain('Give the expense a name.')

    await wrapper.find('[data-testid="receipt-description"]').setValue('Market')
    expect(textOf(wrapper)).toContain('Add at least one item with a price.')

    const [name, price] = wrapper.findAll('[data-testid="receipt-item"] input')
    await name.setValue('Mango')
    await price.setValue('3.50')
    await settle(1)
    expect((wrapper.find('[data-testid="receipt-total"]').element as HTMLInputElement).value).toBe('3.50')

    const item = wrapper.find('[data-testid="receipt-item"]')
    await item.findAll('button').find((button) => button.text() === 'Nobody')!.trigger('click')
    expect(textOf(wrapper)).toContain('Every item needs at least one person.')
    await item.findAll('button').find((button) => button.text() === 'Everyone')!.trigger('click')

    await wrapper.find('[data-testid="receipt-total"]').setValue('5.00')
    await settle(1)
    expect(wrapper.find('[data-testid="receipt-gap"]').text()).toContain('1.50')

    await wrapper.find('[data-testid="receipt-total"]').setValue('0')
    expect(textOf(wrapper)).toContain('The total must be more than zero.')
  })

  it('adds and removes items and extras', async () => {
    readReceiptText.mockResolvedValue(RECEIPT)
    const { wrapper } = await mount()
    await takePhoto(wrapper)

    await wrapper.findAll('button').find((button) => button.text().includes('Add an item'))!.trigger('click')
    expect(wrapper.findAll('[data-testid="receipt-item"]')).toHaveLength(3)
    await wrapper.findAll('[data-testid="receipt-item"]')[2].find('button[aria-label="Remove"]').trigger('click')
    expect(wrapper.findAll('[data-testid="receipt-item"]')).toHaveLength(2)

    await wrapper.findAll('button').find((button) => button.text().includes('Add tax or tip'))!.trigger('click')
    const removes = wrapper.findAll('button[aria-label="Remove"]')
    await removes[removes.length - 1].trigger('click')

    await wrapper.findAll('button').find((button) => button.text().includes('Show the text'))!.trigger('click')
    expect(wrapper.find('pre').text()).toContain('LE PETIT BISTRO')
  })

  it('starts an empty item when nothing could be read, or the reading fails', async () => {
    readReceiptText.mockResolvedValueOnce('blurry')
    const { wrapper } = await mount()
    await takePhoto(wrapper)
    expect(textOf(wrapper)).toContain('No items could be read')
    expect(wrapper.findAll('[data-testid="receipt-item"]')).toHaveLength(1)

    readReceiptText.mockRejectedValueOnce(new Error('Reader crashed'))
    const second = await mount()
    await takePhoto(second.wrapper)
    expect(textOf(second.wrapper)).toContain('Reader crashed')
    expect(second.wrapper.findAll('[data-testid="receipt-item"]')).toHaveLength(1)
  })
})
