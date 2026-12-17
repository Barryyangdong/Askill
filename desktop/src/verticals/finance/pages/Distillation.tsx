// 游资：大厅（不带参数）、一只票几位一起看（?stock=）、某个人的房间（?mentor=&tab=）。
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Hall } from '../mentor/Hall';
import { MentorPicker } from '../mentor/MyMentors';
import { Playbook } from '../mentor/Playbook';
import { Room } from '../mentor/Room';
import { StockDesk } from '../mentor/StockDesk';
import { StockTable } from '../mentor/Table';
import { TalkDesk } from '../mentor/TalkDesk';
import { TodayDesk } from '../mentor/TodayDesk';
import { Section } from '../mentor/parts';
import { MentorDeeds } from '@/components/MentorDeeds';
import { MentorDrill } from '@/components/MentorDrill';
import { MentorLedger } from '@/components/MentorLedger';
import { HistoryPractice } from '@/components/MentorPractice';
import { MentorResearchTime } from '@/components/MentorResearchTime';
import { MentorSources } from '@/components/MentorSources';
import { MentorTraining } from '@/components/MentorTraining';
import { DataState } from '@/components/ui/DataState';
import { mentorApi, type Mentor } from '@/lib/distillation';
import { readAiRuntime } from '@/lib/llmStore';
import { hallLocation, type SourceSeg } from '@/lib/mentorHall';
import { roomHref, roomTab, worldApi, type Hall as HallData, type HallMentor, type RoomTab } from '@/lib/mentorWorld';
import { queryKeys } from '@/lib/query/keys';
import { mentorHallQuery } from '@/lib/query/shared';
import { useRead } from '@/lib/query/useRead';
import './mentorDesk.css';
import './mentorHall.css';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const peopleKey = queryKeys.kb.any('mentor-load', 'list');

function MyMentors({ hall }: { hall: HallData }) {
  const read = useRead(peopleKey, () => mentorApi.list()), client = useQueryClient(), [, setParams] = useSearchParams();
  const mine = (read.data?.mentors ?? []).filter(m => !m.persona && !hall.mentors.some(h => h.id === m.id));
  const go = (id: string) => setParams({ mentor: id, tab: 'sources' });
  const added = (m: Mentor) => { client.setQueryData<{ mentors: Mentor[] }>(peopleKey, old => ({ mentors: [...(old?.mentors ?? []).filter(x => x.id !== m.id), m] })); go(m.id); };
  if (!read.data) return null;
  return <Section title="我加的人物" note="自己收集原帖的人，只能看原帖" extra={<MentorPicker items={mine} onSelect={go} onCreate={added} onImported={added}/>}>
    {mine.length > 0 && <div className="mx-mine">{mine.map(m => <Link key={m.id} to={roomHref(m.id, 'sources')}>{m.name}<span className="num">{m.quoteCount}</span></Link>)}</div>}</Section>;
}

/** 自己加的人物没有档案，只有原帖和素材 */
function OwnMentor({ id, seg, onSeg }: { id: string; seg: SourceSeg; onSeg: (s: SourceSeg) => void }) {
  const read = useRead(peopleKey, () => mentorApi.list()), mentor = read.data?.mentors.find(m => m.id === id);
  if (!read.data) return <DataState loading={!read.error} error={read.error} onRetry={read.retry}/>;
  if (!mentor) return <p className="mx-blank">没有这位人物。<Link to="/distillation">回大厅</Link></p>;
  return <div className="mx-page"><header className="mx-table-head"><Link to="/distillation" className="mx-back">大厅</Link><h1>{mentor.name}</h1><p className="mx-dim">只有原帖，没有人格档案，不能看盘和看票</p></header><MentorSources mentor={mentor} seg={seg} onSeg={onSeg}/></div>;
}

function PersonaRoom({ who, hall }: { who: HallMentor; hall: HallData }) {
  const [params, setParams] = useSearchParams(), [revision, setRevision] = useState(0);
  const old = hallLocation(params), wanted = params.get('tab') || params.get('view') ? roomTab(params.get('tab')) : 'today';
  const tab: RoomTab = wanted === 'today' && old.tab !== 'today' ? old.tab : wanted;
  const rawDate = params.get('date') ?? '', date = DAY.test(rawDate) ? rawDate : '', symbol = /^\d{6}$/.test(params.get('symbol') ?? '') ? params.get('symbol')! : '';
  const key = queryKeys.kb.any('mentor-room', who.id, date), read = useRead(key, signal => worldApi.room(who.id, date, signal), { fallbackError: '没读到' });
  const go = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ mentor: who.id, tab, date, ...next }).filter(([k, v]) => v && !(k === 'tab' && v === 'today'))));
  const aiReady = readAiRuntime().status === 'ok', written = () => { setRevision(n => n + 1); read.retry(); };
  const room = read.data;
  if (!room) return <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="text" rows={6} className="mx-page"/>;
  const mentor: Mentor = { id: who.id, name: who.name, persona: true, summary: room.persona.portrait, version: room.persona.edition, caseCount: who.cases, quoteCount: who.basis.quotes };
  return <Room room={room} mentors={hall.mentors} tab={tab} onTab={t => go({ tab: t, date: '', symbol: t === 'stock' || t === 'talk' ? symbol : '' })}>
    {tab === 'today' && <TodayDesk room={room} date={date} onDate={d => go({ date: d })} roomKey={queryKeys.kb.any('mentor-room', who.id)}/>}
    {tab === 'stock' && <StockDesk room={room} symbol={symbol} onSymbol={s => go({ symbol: s })}/>}
    {tab === 'talk' && <TalkDesk room={room} symbol={symbol}/>}
    {tab === 'playbook' && <Playbook room={room} initialMode={params.get('method') ?? undefined} stage={params.get('stage') ?? undefined} onTrain={method => go({ tab: 'drill', method })}/>}
    {tab === 'deeds' && (room.deeds ? <MentorDeeds mentorId={who.id}/> : <p className="mx-blank">他没有公开过交割单，看看<Link to={roomHref(who.id, 'playbook')}>他的打法</Link>。</p>)}
    {tab === 'ledger' && <MentorLedger mentorId={who.id} aiReady={aiReady} revision={revision} onWritten={written}/>}
    {tab === 'drill' && <MentorTraining mentorId={who.id} initialMode={params.get('method') || undefined} history={<HistoryPractice id={who.id}/>}>
      <MentorResearchTime date={date || room.today?.date || ''} following={!date} dateLabel="AI 对照日" onDate={d => go({ date: d })} onLatest={() => go({ date: '' })} onRefresh={written}/>
      <MentorDrill mentorId={who.id} mentorName={who.name} date={date} latestDate={room.today?.date} aiReady={aiReady} revision={revision} onWritten={written}/></MentorTraining>}
    {tab === 'sources' && <MentorSources mentor={mentor} seg={old.seg ?? 'quotes'} onSeg={seg => go({ seg })}/>}
  </Room>;
}

export function Distillation() {
  const read = useRead(mentorHallQuery.queryKey, signal => worldApi.hall(signal), { staleTime: mentorHallQuery.staleTime, fallbackError: '大厅没读到' });
  const [params, setParams] = useSearchParams(), hall = read.data, id = params.get('mentor') ?? '', stock = params.get('stock') ?? '';
  if (!hall) return <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="text" rows={6}/>;
  if (/^\d{6}$/.test(stock)) return <StockTable key={stock} symbol={stock} hall={hall}/>;
  const who = hall.mentors.find(m => m.id === id);
  if (who) return <PersonaRoom key={who.id} who={who} hall={hall}/>;
  if (id) return <OwnMentor id={id} seg={hallLocation(params).seg ?? 'quotes'} onSeg={seg => setParams({ mentor: id, tab: 'sources', seg })}/>;
  return <Hall hall={hall} mine={<MyMentors hall={hall}/>}/>;
}
