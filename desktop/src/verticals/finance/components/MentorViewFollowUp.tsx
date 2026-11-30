import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArchiveLink } from '@/components/MentorArchive';
import { callBackend, selectedAiRuntime } from '@/lib/backend';
import { readAiRuntime } from '@/lib/llmStore';
import type { PersonView } from '@/lib/mentorViewpoint';

interface FollowUpReply {
  answer: string;
  evidenceIds: string[];
}

export function MentorViewFollowUp({view, date}: {view: PersonView; date: string}) {
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<FollowUpReply>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const ready = readAiRuntime().status === 'ok';

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || active.current || !question.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setReply(undefined);
    setError('');
    try {
      const data = await callBackend<FollowUpReply>('/mentors/' + encodeURIComponent(view.mentorId) + '/view-ask', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({date, frameId: view.frameId, viewId: view.id, question: question.trim(), ...selectedAiRuntime()}),
      });
      if (!controller.signal.aborted) setReply(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '这次追问没有完成，请重试。');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }
  return <section className="mv-box" aria-label="追问本版观点">
    <h3>追问本版观点</h3>
    {ready ? <form className="relative grid gap-2" onSubmit={submit}>
      <label className="sr-only" htmlFor="mentor-view-question">关于此人物和截面的问题</label>
      <textarea id="mentor-view-question" className="w-full rounded border border-line-strong bg-selected p-2 text-sm"
        rows={2} maxLength={1200} disabled={busy} value={question}
        placeholder="为什么把这个方向放在备选？什么变化会让判断失效？"
        onChange={event => {setQuestion(event.target.value); setReply(undefined); setError('');}}/>
      <button className="mentor-button justify-self-start" disabled={busy || !question.trim()}>
        {busy ? '正在核对本版依据…' : '提问'}
      </button>
    </form> : <p><Link className="text-2 underline underline-offset-2 hover:text-1" to="/settings">接入 AI</Link> 后可针对本版行情与人物依据提问。</p>}
    {error && <p role="alert">{error}</p>}
    {reply && <div aria-live="polite"><p>{reply.answer}</p><details>
      <summary>本次回答引用的依据</summary><div className="mv-evidence">
        {view.evidence.filter(item => reply.evidenceIds.includes(item.id)).map(item =>
          <article key={item.id}><strong>{item.title}</strong><p>{item.text}</p><small>{item.source}</small>
            <ArchiveLink path={item.archivePath}/>
            {item.url && /^https?:\/\//i.test(item.url) && <a href={item.url} target="_blank" rel="noreferrer">查看来源 ↗</a>}
          </article>)}
      </div></details></div>}
  </section>;
}
