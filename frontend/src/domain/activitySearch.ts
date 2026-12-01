import { foldText } from '@/domain/expenseSearch'
import { fuzzySearch } from '@/domain/fuzzySearch'

export interface SearchableActivity {
  summary: string
  actorName: string | null
  groupName: string | null
  occurredAt: string
}

export interface ActivityMatch<T extends SearchableActivity> {
  entry: T
  field: 'summary' | 'person' | 'group' | 'date'
  text: string
  indices: number[]
}

export function searchActivity<T extends SearchableActivity>(
  query: string,
  entries: readonly T[],
  dateLabel: (entry: T) => string = () => '',
): ActivityMatch<T>[] {
  const needle = foldText(query.trim())
  if (needle.length === 0) {
    return entries.map((entry) => ({ entry, field: 'summary', text: entry.summary, indices: [] }))
  }

  const candidates = entries.map((entry) => {
    const fields: Array<{ field: ActivityMatch<T>['field']; text: string }> = [
      { field: 'summary', text: entry.summary },
      { field: 'person', text: entry.actorName ?? '' },
      { field: 'group', text: entry.groupName ?? '' },
      { field: 'date', text: dateLabel(entry) },
      { field: 'date', text: entry.occurredAt.slice(0, 10) },
    ]
    return { entry, fields: fields.filter((candidate) => candidate.text) }
  })

  return fuzzySearch(needle, candidates, (candidate) => candidate.fields.map((field) => foldText(field.text)))
    .map((result) => {
      const matched = result.item.fields[result.fieldIndex]
      return { entry: result.item.entry, field: matched.field, text: matched.text, indices: result.indices }
    })
}
