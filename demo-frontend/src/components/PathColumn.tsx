import { buildTree, formatFactValue, hasValue, humanizeKey, type TreeItem } from '../format'
import type { SessionState, TreeNode } from '../types'

interface PathColumnProps {
  state: SessionState | null
  replay: boolean
  onReplay: (next: boolean) => void
  onBack: (nodeId: string) => void
  status: string | null
}

const KIND_LABEL: Record<TreeNode['kind'], string> = {
  question: 'Question',
  decision: 'Decision',
  info: 'Note',
}

export function PathColumn({ state, replay, onReplay, onBack, status }: PathColumnProps) {
  return (
    <div className="path-column">
      <section className="panel" aria-label="Tree">
        <div className="panel-head">
          <h2>Tree</h2>
          <label className="replay">
            <input
              type="checkbox"
              checked={replay}
              onChange={(event) => onReplay(event.target.checked)}
            />
            Replay sample
          </label>
        </div>
        {replay ? (
          <p className="banner">Sample path for the pitch. Live updates stay paused.</p>
        ) : null}
        {state && state.nodes.length > 0 ? (
          <ol className="tree">
            <NodeList items={buildTree(state.nodes, state.dormant)} onBack={onBack} />
          </ol>
        ) : (
          <p className="empty">The path appears here once the assistant starts.</p>
        )}
        <CurrentStep state={state} />
        {status ? <p className="status-line">{status}</p> : null}
      </section>

      <section className="panel" aria-label="Facts">
        <div className="panel-head">
          <h2>Facts</h2>
        </div>
        {state && Object.keys(state.facts).length > 0 ? (
          <dl className="facts">
            {Object.entries(state.facts).map(([key, value]) => (
              <FactRow key={key} fact={key} value={value} />
            ))}
          </dl>
        ) : (
          <p className="empty">Facts show up as questions are answered.</p>
        )}
      </section>

      <section className="panel" aria-label="Documents">
        <div className="panel-head">
          <h2>Documents</h2>
        </div>
        {state && state.documents.length > 0 ? (
          state.documents.map((document) => (
            <article className="doc" key={document.id}>
              <h3>{document.title}</h3>
              <p>{document.summary}</p>
              {document.url ? (
                <a href={document.url} target="_blank" rel="noreferrer">
                  Open draft
                </a>
              ) : null}
            </article>
          ))
        ) : (
          <p className="empty">Documents appear at the end of the path.</p>
        )}
      </section>
    </div>
  )
}

function FactRow({ fact, value }: { fact: string; value: unknown }) {
  return (
    <>
      <dt>{humanizeKey(fact)}</dt>
      <dd>{hasValue(value) ? formatFactValue(fact, value) : '—'}</dd>
    </>
  )
}

function CurrentStep({ state }: { state: SessionState | null }) {
  if (!state?.current) {
    return (
      <div className="current-step">
        <p className="eyebrow">Current step</p>
        <h3>{state?.done ? 'Path complete' : 'Waiting for the first step'}</h3>
      </div>
    )
  }

  const previous = state.current.previous_value
  return (
    <div className="current-step">
      <p className="eyebrow">Current step</p>
      <h3>{state.current.title}</h3>
      {hasValue(previous) ? (
        <p className="previously">Previously: {formatFactValue(state.current.fact, previous)}</p>
      ) : null}
    </div>
  )
}

function NodeList({ items, onBack }: { items: TreeItem[]; onBack: (nodeId: string) => void }) {
  const firstDormant = items.findIndex((item) => item.node.status === 'dormant')
  return (
    <>
      {items.map((item, index) => (
        <NodeBranch
          key={item.node.id}
          item={item}
          onBack={onBack}
          markLeft={index === firstDormant}
        />
      ))}
    </>
  )
}

function NodeBranch({
  item,
  onBack,
  markLeft,
}: {
  item: TreeItem
  onBack: (nodeId: string) => void
  markLeft: boolean
}) {
  const { node, children } = item
  const clickable = node.kind === 'question' && node.status === 'answered'
  const value = node.kind === 'question' && hasValue(node.value) ? formatFactValue(node.fact, node.value) : null
  const limbClass = node.status === 'dormant' ? 'tree-children dormant-limb' : 'tree-children'

  return (
    <li className="node" data-status={node.status}>
      {markLeft ? <span className="left-branch">Left this branch</span> : null}
      {clickable ? (
        <button type="button" className="node-card" onClick={() => onBack(node.id)}>
          <NodeBody node={node} value={value} hint="Step back" />
        </button>
      ) : (
        <div className="node-card">
          <NodeBody node={node} value={value} hint={node.status === 'current' ? 'Now' : null} />
        </div>
      )}
      {children.length > 0 ? (
        <ol className={limbClass}>
          <NodeList items={children} onBack={onBack} />
        </ol>
      ) : null}
    </li>
  )
}

function NodeBody({ node, value, hint }: { node: TreeNode; value: string | null; hint: string | null }) {
  return (
    <>
      <span className="node-kicker">
        <span>{KIND_LABEL[node.kind]}</span>
        {hint ? <span className="step-back">{hint}</span> : null}
      </span>
      <span className="node-title">{node.title}</span>
      {value ? <span className="node-value">{value}</span> : null}
    </>
  )
}
