import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterLinkStub } from '@vue/test-utils'
import GrabImportView from '@/views/GrabImportView.vue'
import { ALICE, GROUP_ID, fakeApi, mountView, settle, testExpense, testGroup, textOf } from '../support/viewHarness'

const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { groupId: GROUP_ID }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace }),
  RouterLink: RouterLinkStub,
}))

const ride = (code: string, amount: number, day: string) => ({
  bookingCode: code,
  localDate: day,
  occurredAt: `${day}T14:46:00+07:00`,
  pickup: 'Leaf Hostel',
  dropoff: 'Museum Of Broken Relationships',
  fleetType: 'Standard Bike',
  currency: 'THB',
  amount,
  countryCode: 'TH',
})

const statement = {
  rides: [ride('A-NEW', 41, '2026-11-20'), ride('A-TYPED', 36, '2026-11-20'), ride('A-DONE', 116, '2026-11-19')],
  declaredTripCount: 4,
}

function client(group = testGroup({ optionalFields: ['country'] }), overrides: Record<string, unknown> = {}) {
  return fakeApi({
    '/groups': () => group,
    '/import/grab/read': () => statement,
    '/import/duplicates': () => ({ matches: [{ fingerprint: 'grab:A-DONE' }] }),
    '/import/statement/commit': () => ({ createdExpenses: 1, skippedRows: 0 }),
    ...overrides,
  })
}

async function choose(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper']) {
  const input = wrapper.find('[data-testid="grab-file"]')
  Object.defineProperty(input.element, 'files', { value: [new File(['%PDF'], 'statement.pdf')], configurable: true })
  await input.trigger('change')
  await settle()
  await vi.waitFor(() => expect(wrapper.find('[data-testid="grab-file"]').element.closest('label')?.querySelector('svg')).toBeFalsy())
}

async function commitAndWait(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'], api: ReturnType<typeof fakeApi>) {
  await wrapper.find('[data-testid="grab-commit"]').trigger('click')
  await vi.waitFor(() => expect(api.post.mock.calls.some(([path]) => path === '/import/statement/commit')).toBe(true))
  await settle()
}

beforeEach(() => replace.mockClear())

describe('importing Grab rides', () => {
  it('reads the statement and sorts the rides into new, typed by hand and already imported', async () => {
    const api = client()
    const { wrapper } = await mountView(GrabImportView, {
      api,
      groups: [testGroup({ optionalFields: ['country'] })],
      expenses: [testExpense({ id: 'typed', description: 'Grab to museum', amount: 36, currency: 'THB', spentAt: '2026-11-20T12:00:00Z' })],
    })
    await choose(wrapper)

    expect(api.upload).toHaveBeenCalledWith('/import/grab/read', expect.objectContaining({ file: expect.any(File) }))
    expect(api.post).toHaveBeenCalledWith('/import/duplicates', { fingerprints: ['grab:A-NEW', 'grab:A-TYPED', 'grab:A-DONE'], groupId: null })

    const states = wrapper.findAll('[data-testid="grab-ride"]').map((row) => row.attributes('data-state'))
    expect(states).toEqual(['new', 'probable', 'imported'])
    expect(wrapper.find('[data-testid="grab-summary"]').text()).toContain('3 rides read (the statement says 4)')
    expect(textOf(wrapper)).toContain('Looks already added')
    expect(wrapper.find('[data-testid="grab-commit"]').text()).toBe('Import 1 ride')
  })

  it('imports the ticked rides as expenses with their country, time and booking code', async () => {
    const api = client()
    const { wrapper } = await mountView(GrabImportView, { api, groups: [testGroup({ optionalFields: ['country'] })] })
    await choose(wrapper)

    const boxes = wrapper.findAll('[data-testid="grab-ride"] input[type="checkbox"]')
    await boxes[2].setValue(true)
    const people = wrapper.findAll('label input[type="checkbox"]').filter((box) => !box.element.closest('[data-testid="grab-ride"]'))
    await people[1].setValue(false)

    await commitAndWait(wrapper, api)

    const [, body] = api.post.mock.calls.find(([path]) => path === '/import/statement/commit')!
    expect(body.skipDuplicates).toBe(true)
    expect(body.rows).toHaveLength(2)
    expect(body.rows[0]).toEqual(expect.objectContaining({
      paidByMemberId: ALICE,
      currency: 'THB',
      amount: 41,
      spentAt: '2026-11-20T12:00:00Z',
      fingerprint: 'grab:A-NEW',
      countryCode: 'TH',
      occurredAt: '2026-11-20T14:46:00+07:00',
      splits: [{ memberId: ALICE, value: null }],
    }))
    expect(body.rows[0].notes).toContain('A-NEW')
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('Imported 1 rides.'))
    expect(replace).toHaveBeenCalledWith({ name: 'group', params: { groupId: GROUP_ID } })
  })

  it('leaves the country out when the group does not use it, and says what was skipped', async () => {
    const api = client(testGroup(), { '/import/statement/commit': () => ({ createdExpenses: 1, skippedRows: 1 }) })
    const { wrapper } = await mountView(GrabImportView, { api })
    await choose(wrapper)

    await commitAndWait(wrapper, api)

    const [, body] = api.post.mock.calls.find(([path]) => path === '/import/statement/commit')!
    expect(body.rows.every((row: { countryCode: unknown }) => row.countryCode === null)).toBe(true)
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('skipped 1 already there'))
  })

  it('says when the file has no trips, or cannot be read', async () => {
    const empty = client(testGroup(), { '/import/grab/read': () => ({ rides: [], declaredTripCount: null }) })
    const first = await mountView(GrabImportView, { api: empty })
    await choose(first.wrapper)
    expect(textOf(first.wrapper)).toContain('No trips were found in that file.')

    const broken = client(testGroup(), { '/import/grab/read': () => { throw new Error('That file could not be read as a PDF.') } })
    const second = await mountView(GrabImportView, { api: broken })
    await choose(second.wrapper)
    expect(textOf(second.wrapper)).toContain('could not be read as a PDF')
  })

  it('reports an import that fails', async () => {
    const api = client(testGroup(), { '/import/statement/commit': () => { throw new Error('Server said no') } })
    const { wrapper } = await mountView(GrabImportView, { api })
    await choose(wrapper)

    await wrapper.find('[data-testid="grab-commit"]').trigger('click')
    await vi.waitFor(() => expect(textOf(wrapper)).toContain('Server said no'))
  })
})
