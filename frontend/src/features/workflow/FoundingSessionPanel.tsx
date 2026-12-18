import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input } from '@/components/ui';
import { useFoundingStore, type FoundingCommand, type FoundingSession } from '@/stores/foundingStore';

type ReviewProps = {
  current: NonNullable<FoundingSession['current']>;
  review: NonNullable<FoundingSession['voice_review']>;
  sendCommand: NonNullable<ReturnType<typeof useFoundingStore.getState>['sendCommand']>;
};

function VoiceAnswerReview({ current, review, sendCommand }: ReviewProps) {
  const [value, setValue] = useState(review.value);
  const [seconds, setSeconds] = useState(5);
  const [phase, setPhase] = useState<'counting' | 'editing' | 'sending'>('counting');
  const [error, setError] = useState('');
  const sending = useRef(false);
  const valid = value.trim() && (!current.options?.length || current.options.some(o => o.id === value));

  const submit = useCallback(async (cancel: boolean) => {
    const store = useFoundingStore.getState();
    if (sending.current || store.session?.voice_review?.id !== review.id ||
        store.sendCommand !== sendCommand || !current.fact || (!cancel && !valid)) return;
    sending.current = true;
    setPhase('sending');
    setError('');
    try {
      await sendCommand(cancel
        ? { type: 'cancel_review', review_id: review.id }
        : { type: 'answer', fact: current.fact, value: value.trim(), review_id: review.id });
    } catch (err) {
      sending.current = false;
      setPhase('editing');
      setError(err instanceof Error ? err.message : 'Could not send your answer. Please retry.');
    }
  }, [current.fact, review.id, sendCommand, valid, value]);

  useEffect(() => {
    if (phase !== 'counting' || !valid) return;
    const countdown = window.setInterval(() => setSeconds(s => Math.max(0, s - 1)), 1000);
    const save = window.setTimeout(() => void submit(false), 5000);
    return () => {
      window.clearInterval(countdown);
      window.clearTimeout(save);
    };
  }, [phase, submit, valid]);

  const pause = () => setPhase('editing');
  const disabled = phase === 'sending';
  return (
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(false); }}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <strong>Voice answer</strong>
        <span role="status">{disabled ? 'Updating…' : phase === 'counting' && valid
          ? `Saving in ${seconds}s` : 'Review and save when ready'}</span>
      </div>
      {current.options?.length ? (
        <select className="w-full rounded border bg-surface-rail p-2" aria-label={current.title}
          value={value} disabled={disabled} onFocus={pause}
          onChange={event => { pause(); setValue(event.target.value); }}>
          {!valid && <option value={value} disabled>Choose an answer</option>}
          {current.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      ) : (
        <Input aria-label={current.title} type={current.value_type === 'number' ? 'number' : 'text'}
          value={value} disabled={disabled} onFocus={pause}
          onChange={event => { pause(); setValue(event.target.value); }} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled || !valid}>Save now</Button>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => void submit(true)}>Cancel</Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function FoundingSessionPanel() {
  const session = useFoundingStore((s) => s.session);
  const email = useFoundingStore((s) => s.email);
  const status = useFoundingStore((s) => s.status);
  const sendCommand = useFoundingStore((s) => s.sendCommand);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = session?.current;
  async function send(command: FoundingCommand) {
    if (!sendCommand || busy) return;
    setBusy(true); setError(null);
    try { await sendCommand(command); setAnswer(''); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not send answer.'); }
    finally { setBusy(false); }
  }
  return (
    <section className="h-full overflow-y-auto p-5 space-y-5" aria-label="Live founding session">
      <header><h2 className="text-xl font-semibold">Your founding session</h2>
        <p className="text-sm text-text-secondary">Speak English with Bonkoai or use the controls below.</p></header>
      {status && <p role="status" className="rounded border p-3 text-sm">{status}</p>}
      {email?.type === 'draft' && <article className="rounded border p-4 space-y-2 break-words">
        <h3 className="font-semibold">Email draft · Not sent</h3>
        <p>To {email.to}</p><strong>{email.subject}</strong>
        <p className="whitespace-pre-wrap">{email.body}</p>
        <p>Say “Send it” to confirm or tell Bonko what to change.</p>
      </article>}
      {email?.type === 'sent' && <p role="status">Email sent to {email.to}</p>}
      {!session && <p className="text-text-secondary">Start the session to connect with the voice assistant.</p>}
      {current && <article className="rounded-lg border p-4 space-y-3" key={current.node_id}>
        <h3 className="font-semibold">{current.title}</h3><p>{current.fact === 'activity' ? 'What will your business do? For example, “I design websites for local shops.”' : current.say}</p>
        {current.help && <p className="text-sm text-text-secondary">{current.help}</p>}
        {current.fact && (session.voice_review && sendCommand ? (
          <VoiceAnswerReview key={session.voice_review.id} current={current} review={session.voice_review} sendCommand={sendCommand} />
        ) : current.options?.length ? <div className="flex flex-wrap gap-2">
          {current.options.map((option) => <Button key={option.id} disabled={!sendCommand || busy} onClick={() => void send({ type: 'answer', fact: current.fact!, value: option.id })}>{option.label}</Button>)}
        </div> : <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (answer.trim()) void send({ type: 'answer', fact: current.fact!, value: answer.trim() }); }}>
          <Input aria-label={current.title} type={current.value_type === 'number' ? 'number' : 'text'} value={answer} onChange={(event) => setAnswer(event.target.value)} disabled={!sendCommand || busy} />
          <Button type="submit" disabled={!sendCommand || busy || !answer.trim()}>Answer</Button>
        </form>)}
      </article>}
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {session?.done && <div className="space-y-2"><p className="font-semibold">Your founding path is complete.</p><Button disabled={!sendCommand || busy} onClick={() => void send({ type: 'documents' })}>Prepare checklist</Button></div>}
      {session && Object.keys(session.facts).length > 0 && <section><h3 className="font-semibold mb-2">Collected facts</h3><dl className="space-y-2">{Object.entries(session.facts).map(([key, value]) => <div key={key} className="flex justify-between gap-4 text-sm"><dt>{key.replaceAll('_', ' ')}</dt><dd className="text-right">{typeof value === 'string' ? value : JSON.stringify(value)}</dd></div>)}</dl></section>}
      {session?.documents.map((doc) => <article key={doc.id} className="rounded border p-4"><h3 className="font-semibold">{doc.title}</h3><p className="whitespace-pre-wrap text-sm mt-2">{doc.summary}</p></article>)}
    </section>
  );
}

export function FoundingPathRail() {
  const session = useFoundingStore((s) => s.session);
  const sendCommand = useFoundingStore((s) => s.sendCommand);
  const [error, setError] = useState<string | null>(null);
  return <section className="p-4 space-y-4 overflow-y-auto h-full" aria-label="Founding decision tree"><h2 className="font-semibold">Your founding path</h2>
    {!session && <p className="text-sm text-text-secondary">The active path and abandoned branches appear here when the session starts.</p>}
    <ol className="space-y-2">{session?.nodes.map((node) => <li key={node.id} className="rounded border p-3 text-sm"><button className="text-left w-full disabled:cursor-default" disabled={!sendCommand || node.status !== 'answered'} onClick={() => { setError(null);
        if (session.voice_review) useFoundingStore.setState({ session: { ...session, voice_review: undefined } });
        void sendCommand?.({ type: 'back', node_id: node.id }).catch((err) => setError(String(err))); }}><span className="block font-medium">{node.title}</span><span className="text-text-secondary">{node.status}{node.value != null ? ` · ${String(node.value)}` : ''}</span>{node.status === 'answered' && <span className="block text-xs mt-1">Return to this step</span>}</button></li>)}</ol>
    {!!session?.dormant.length && <section className="opacity-50"><h3 className="text-sm font-semibold mb-2">Dormant branches</h3>{session.dormant.map((node) => <div key={node.id} className="border rounded p-2 text-sm mb-2">{node.title}</div>)}</section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
