import { activeMembership, type PlayerMembership } from './playerEnrollment.ts';
import type { readPlayerTable, TableMapping, TableMeta } from './playerTable';
import type { PlayerTablePage } from './playerTablePages';

export interface PlayerTableDraft {
  raw: string;
  table?: ReturnType<typeof readPlayerTable>;
  mapping: TableMapping;
  meta: TableMeta;
  staged: PlayerTablePage | null;
  stagedMaskedRank: boolean;
  stagedSequence?: string;
  pageSequence?: string;
  lastColumns: string[];
}

// One tab only. A membership renewal remounts the form, but must not erase pasted pages.
// Keep raw standings out of browser storage and never enumerate another member's drafts.
const drafts = new Map<string, {userId:string; matchId:string; seq?:string; data:PlayerTableDraft}>();

function canRead(member:PlayerMembership|null, entry:{userId:string;matchId:string;seq?:string}) {
  return activeMembership(member) && member.userId===entry.userId &&
    member.matches.some(m=>m.matchId===entry.matchId && m.spmatchSeq===entry.seq);
}

export function listPlayerTableDrafts(member:PlayerMembership|null, matchId?:string) {
  return Array.from(drafts).filter(([,entry])=>canRead(member,entry) && (!matchId || entry.matchId===matchId))
    .map(([id,{matchId,data}])=>({id,matchId,division:data.meta.divisionName || data.meta.divisionId,
      divisionId:data.meta.divisionId,date:data.meta.date,stagedCount:data.staged?.players.length ?? 0}));
}

export function readPlayerTableDraft(member:PlayerMembership, matchId:string, id:string) {
  const entry=drafts.get(id);
  return entry?.matchId===matchId && canRead(member,entry) ? entry.data : undefined;
}

export function savePlayerTableDraft(member:PlayerMembership,id:string,data:PlayerTableDraft) {
  const {matchId,divisionId,date}=data.meta;
  const match=member.matches.find(m=>m.matchId===matchId);
  if (!match || !activeMembership(member)) return;
  const previous=drafts.get(id);
  if (previous && (previous.matchId!==matchId || !canRead(member,previous))) return;
  if (data.staged && (data.staged.matchId!==matchId || data.staged.divisionId!==divisionId || data.staged.date!==date)) return;
  if (data.raw || data.staged) drafts.set(id,{userId:member.userId,matchId,seq:match.spmatchSeq,data});
  else drafts.delete(id);
}

export function discardPlayerTableDraft(member:PlayerMembership,matchId:string,id:string) {
  if (readPlayerTableDraft(member,matchId,id)) drafts.delete(id);
}

// Bind cleanup to the exact preview. An old response must never discard later edits.
export function onPlayerTableDraftCommitted(member:PlayerMembership, matchId:string, id:string) {
  const previewed=readPlayerTableDraft(member,matchId,id);
  return (saved:{matchId:string;divisionId:string;date:string})=>{
    if (previewed && drafts.get(id)?.data===previewed && saved.matchId===matchId &&
        saved.divisionId===previewed.meta.divisionId.trim() && saved.date===previewed.meta.date) drafts.delete(id);
  };
}
