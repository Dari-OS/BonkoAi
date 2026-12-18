import type { SessionState, TreeNode } from './types'

const FACT_LABELS: Record<string, string> = {
  activity: 'Activity',
  commitment: 'Commitment',
  annual_revenue_eur: 'Expected revenue',
  vat_option: 'VAT choice',
  full_name: 'Full name',
  business_address: 'Business address',
}

const VALUE_LABELS: Record<string, string> = {
  full_time: 'Full-time',
  side: 'On the side of a job',
  stay_exempt: 'Stay VAT-exempt',
  opt_in: 'Opt into charging VAT',
}

export function humanizeKey(key: string): string {
  const known = FACT_LABELS[key]
  if (known) return known
  const words = key
    .replace(/_eur$/, '')
    .split('_')
    .filter((part) => part.length > 0)
  if (words.length === 0) return key
  return words.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
}

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    return new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value)
  }
  if (typeof value === 'string') return VALUE_LABELS[value] ?? value
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return JSON.stringify(value)
}

export function formatFactValue(fact: string | null | undefined, value: unknown): string {
  if (fact === 'annual_revenue_eur' && typeof value === 'number') {
    const amount = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(value)
    return `EUR ${amount}`
  }
  return formatValue(value)
}

export function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== ''
}

export interface TreeItem {
  node: TreeNode
  children: TreeItem[]
}

export function buildTree(nodes: TreeNode[], dormant: TreeNode[]): TreeItem[] {
  const all = [...nodes, ...dormant]
  const known = new Set(all.map((node) => node.id))
  const childrenOf = new Map<string | null, TreeNode[]>()

  for (const node of all) {
    const parent = node.parent_id && known.has(node.parent_id) ? node.parent_id : null
    const list = childrenOf.get(parent)
    if (list) list.push(node)
    else childrenOf.set(parent, [node])
  }

  const walk = (parentId: string | null): TreeItem[] =>
    (childrenOf.get(parentId) ?? []).map((node) => ({
      node,
      children: walk(node.id),
    }))

  return walk(null)
}

export function parseSessionState(raw: string): SessionState {
  const data: unknown = JSON.parse(raw)
  if (!data || typeof data !== 'object') {
    throw new Error('Tree payload was not an object')
  }
  const record = data as Partial<SessionState>
  if (!Array.isArray(record.nodes)) {
    throw new Error('Tree payload is missing nodes')
  }
  return {
    session_id: typeof record.session_id === 'string' ? record.session_id : '',
    done: Boolean(record.done),
    facts:
      record.facts && typeof record.facts === 'object' && !Array.isArray(record.facts)
        ? record.facts
        : {},
    current: record.current ?? null,
    nodes: record.nodes,
    dormant: Array.isArray(record.dormant) ? record.dormant : [],
    documents: Array.isArray(record.documents) ? record.documents : [],
  }
}

export function slugPart(value: string, fallback: string): string {
  const base = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  return base || fallback
}
