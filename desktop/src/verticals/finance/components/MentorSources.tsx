// 「原帖」：他说过的话、原帖里的问答、素材导入，三段合在一个入口里。有没有人格档案都能看。
import { useEffect, useState } from 'react';
import { mentorApi, type Mentor, type Profile } from '@/lib/distillation';
import type { SourceSeg } from '@/lib/mentorHall';
import { DataState } from './ui/DataState';
import { SegmentedToggle } from './ui/SegmentedToggle';
import { archiveResources, ArchiveLink, MentorDialogues, MentorRecords } from './MentorArchive';
import { MentorMaterials } from './MentorMaterials';
import { Block } from './mentorParts';

const SEGS: {key: SourceSeg; label: string}[] = [{key: 'quotes', label: '他说过的话'}, {key: 'dialogues', label: '原帖问答'}, {key: 'materials', label: '导入素材'}];

function Quotes({profile}: {profile: Profile}) {
  const [limit, more] = useState(12);
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const matches = term ? profile.quotes.filter(q => [q.date, q.text, q.source, q.url].some(v => v.toLowerCase().includes(term))) : profile.quotes;
  return <Block title="他说过的话" count={profile.quotes.length} label="他说过的话">
    <div className="mh-pad mh-quotes">
      {!!profile.recordCount && <MentorRecords id={profile.id} count={profile.recordCount}/>}
      {profile.quotes.length ? <>
        <input type="search" className="mh-search" aria-label="搜索人物原话" placeholder="搜原话、日期或回复编号" value={search}
          onChange={e => { setSearch(e.target.value); more(12); }}/>
        <p role="status" className="mh-empty">{term ? <>搜到 <span className="num">{matches.length}</span> 条</> : <>共 <span className="num">{matches.length}</span> 条，按时间排</>}</p>
        <ol className="mh-quote-list">{matches.slice(0, limit).map((q, i) => <li key={i}>
          <time className="num">{q.date}</time>
          <blockquote>{q.text}</blockquote>
          <p className="mh-quote-src">{/^https?:\/\//i.test(q.url)
            ? <a className="link" target="_blank" rel="noreferrer" href={q.url}>{q.source}</a> : <span>{q.source}</span>}<ArchiveLink path={q.archivePath}/></p>
        </li>)}</ol>
        {matches.length > limit && <button type="button" className="mentor-button" onClick={() => more(n => n + 12)}>再看 12 条</button>}
      </> : <p className="mh-empty">还没有收录他的公开发言。可以到「导入素材」里补。</p>}
    </div>
  </Block>;
}

export function MentorSourcesView({mentor, profile, seg, onSeg}: {mentor: Mentor; profile: Profile; seg: SourceSeg; onSeg: (seg: SourceSeg) => void}) {
  const resources = archiveResources(profile);
  return <div className="mh-sources">
    <div className="mh-sources-bar">
      <SegmentedToggle label="原帖分类" value={seg} options={SEGS} onChange={onSeg}/>
      {resources.home && <a className="link" href={resources.home} target="_blank" rel="noreferrer">打开本机的原帖与截图档案</a>}
    </div>
    {seg === 'quotes' && <Quotes profile={profile}/>}
    {seg === 'dialogues' && <Block title="原帖问答" label="原帖问答"><div className="mh-pad">
      {resources.dialogues ? <MentorDialogues id={profile.id} path={resources.dialogues}/>
        : <p className="mh-empty">现有资料里还没有能核对双方发言的问答。</p>}
    </div></Block>}
    {seg === 'materials' && <MentorMaterials key={mentor.id} mentor={mentor}/>}
  </div>;
}

export function MentorSources({mentor, seg, onSeg}: {mentor: Mentor; seg: SourceSeg; onSeg: (seg: SourceSeg) => void}) {
  const [profile, setProfile] = useState<Profile>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setProfile(undefined); setError('');
    mentorApi.profile(mentor.id).then(p => { if (active) setProfile(p); }, e => { if (active) setError(e instanceof Error ? e.message : '原帖没读到'); });
    return () => { active = false; };
  }, [mentor.id, mentor.version, retry]);
  if (!profile) return <DataState loading={!error} error={error} errorTitle="原帖没读到" onRetry={() => setRetry(n => n + 1)} skeleton="text" rows={5} className="mh-block mh-pad"/>;
  return <MentorSourcesView mentor={mentor} profile={profile} seg={seg} onSeg={onSeg}/>;
}
