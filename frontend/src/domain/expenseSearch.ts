import { fuzzySearch } from '@/domain/fuzzySearch'

export interface SearchableExpense {
  id: string
  description: string
  notes?: string | null
  amount: number
  currency: string
  amountInBaseCurrency: number
  spentAt?: string
}

export interface ExpenseSearchContext<T extends SearchableExpense> {
  categoryName?: (expense: T) => string | null | undefined
  peopleNames?: (expense: T) => string[]
  countryName?: (expense: T) => string | null | undefined
  dateLabel?: (expense: T) => string | null | undefined
}

export interface ExpenseMatch<T extends SearchableExpense> {
  expense: T
  field: 'description' | 'notes' | 'category' | 'people' | 'country' | 'amount' | 'date'
  text: string
  indices: number[]
}

export function foldText(text: string): string {
  return [...text].map((character) => character.normalize('NFD')[0] ?? character).join('').toLowerCase()
}

export function searchExpenses<T extends SearchableExpense>(
  query: string,
  expenses: readonly T[],
  context: ExpenseSearchContext<T> = {},
): ExpenseMatch<T>[] {
  const needle = foldText(query.trim())
  if (needle.length === 0) {
    return expenses.map((expense) => ({ expense, field: 'description', text: expense.description, indices: [] }))
  }

  const candidates = expenses.map((expense) => {
    const fields: Array<{ field: ExpenseMatch<T>['field']; text: string }> = [
      { field: 'description', text: expense.description },
      { field: 'notes', text: expense.notes ?? '' },
      { field: 'category', text: context.categoryName?.(expense) ?? '' },
      ...[...new Set(context.peopleNames?.(expense) ?? [])].map((name) => ({ field: 'people' as const, text: name })),
      { field: 'country', text: context.countryName?.(expense) ?? '' },
      { field: 'date', text: context.dateLabel?.(expense) ?? '' },
      { field: 'date', text: expense.spentAt?.slice(0, 10) ?? '' },
      {
        field: 'amount',
        text: expense.amountInBaseCurrency === expense.amount
          ? `${expense.amount.toFixed(2)} ${expense.currency}`
          : `${expense.amount.toFixed(2)} ${expense.currency} · ${expense.amountInBaseCurrency.toFixed(2)}`,
      },
    ]
    return { expense, fields: fields.filter((entry) => entry.text) }
  })

  return fuzzySearch(needle.replace(',', '.'), candidates, (candidate) => candidate.fields.map((entry) => foldText(entry.text)))
    .map((result) => {
      const matched = result.item.fields[result.fieldIndex]
      return { expense: result.item.expense, field: matched.field, text: matched.text, indices: result.indices }
    })
}
