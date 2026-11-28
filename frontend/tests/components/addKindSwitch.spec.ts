import { describe, expect, it } from 'vitest'
import { RouterLinkStub, mount } from '@vue/test-utils'
import AddKindSwitch from '@/components/expenses/AddKindSwitch.vue'

const mountSwitch = (current: 'expense' | 'settlement' | 'other') =>
  mount(AddKindSwitch, {
    props: { current },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })

describe('choosing what to record', () => {
  it('offers expense, settlement and other, in that order, and marks the one being written', () => {
    const wrapper = mountSwitch('other')

    expect(wrapper.findAll('[data-testid^="record-"]').map((tab) => tab.attributes('data-testid')))
      .toEqual(['record-expense', 'record-settlement', 'record-other'])
    expect(wrapper.find('[data-testid="record-other"]').attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-testid="record-expense"]').attributes('aria-current')).toBeUndefined()
    expect(wrapper.find('[data-testid="record-payment"]').exists()).toBe(false)
  })

  it('swaps the form without leaving a step behind to go back to', () => {
    const wrapper = mountSwitch('expense')

    for (const testid of ['record-expense', 'record-settlement', 'record-other']) {
      expect(wrapper.find(`[data-testid="${testid}"]`).attributes('replace')).toBeDefined()
    }
  })
})
