export type NodeKind = 'question' | 'decision' | 'info'
export type NodeStatus = 'answered' | 'current' | 'dormant'
export type ValueType = 'text' | 'number' | 'choice'

export interface ChoiceOption {
  id: string
  label: string
}

export interface SourceLink {
  title: string
  url: string
}

export interface Step {
  node_id: string
  kind: 'question' | 'info'
  title: string
  say: string
  fact: string | null
  value_type: ValueType | null
  options: ChoiceOption[] | null
  previous_value: unknown
  help?: string
  sources?: SourceLink[]
}

export interface TreeNode {
  id: string
  title: string
  kind: NodeKind
  status: NodeStatus
  parent_id: string | null
  fact: string | null
  value: unknown
}

export interface FoundingDocument {
  id: string
  title: string
  summary: string
  url?: string | null
}

export interface SessionState {
  session_id: string
  done: boolean
  facts: Record<string, unknown>
  current: Step | null
  nodes: TreeNode[]
  dormant: TreeNode[]
  documents: FoundingDocument[]
}

export interface BackCommand {
  type: 'back'
  node_id: string
}

export const TREE_TOPIC = 'bonkoai.tree'
export const COMMAND_TOPIC = 'bonkoai.command'
