import { callBackend, selectedAiRuntime } from './backend';

export interface FrameChoice {
  id: string;
  slot: string;
  asOf: string;
  kind: string;
}
export interface ViewEvidence {
  id: string;
  kind: string;
  title: string;
  text: string;
  source: string;
  url?: string;
  archivePath?: string;
}
export interface Direction {
  id: string;
  theme: string;
  role: string;
  rank: '主攻观察' | '备选' | '等待' | '回避';
  play: string;
  trigger: string;
  cancel: string;
  samples: string[];
  evidenceIds: string[];
}
export interface PersonView {
  readout?: {level: 'tested' | 'candidate' | 'contested' | 'secondary' | 'none'; factIds: string[]; ruleId?: string};
  playbook?: import('./mentorPlaybook').MentorPlaybook;
  marketWindow?: import('./mentorPlaybook').MarketWindow;
  id: string;
  frameId: string;
  mentorId: string;
  mentorName: string;
  asOf: string;
  mode: 'ai' | 'rules';
  headline: string;
  summary: string;
  notice: string;
  stance: string;
  directions: Direction[];
  evidence: ViewEvidence[];
  evidenceIds: string[];
  change: string;
}
export interface ViewWatch {
  id: string;
  viewId: string;
  frameId: string;
  date: string;
  directionId: string;
  mentorId: string;
  mentorName: string;
  theme: string;
  role: string;
  asOf: string;
  play: string;
  trigger: string;
  cancel: string;
  status: string;
  reason: string;
  events?: {frameId: string; asOf: string; status: string; reason: string}[];
}
export interface ViewpointResponse {
  date: string;
  frames: FrameChoice[];
  frame: (FrameChoice & {marketScope?: 'full-day' | 'as-of'; facts: {id?: string; group?: MarketGroup; label: string; value: string | number; source: string}[]; gaps: string[]}) | null;
  view: PersonView | null;
  history: {id: string; frameId: string; asOf: string; headline: string; mode: string; change: string}[];
  watches: ViewWatch[];
  gaps: string[];
}
export type MarketGroup = 'index' | 'breadth' | 'emotion' | 'themes' | 'flows' | 'leaders' | 'intraday' | 'events';
export interface ViewSelector {
  date?: string;
  frameId?: string;
  viewId?: string;
}
type WatchAction = {action: 'pin'; viewId: string; directionId: string} | {action: 'remove'; watchId: string};

export function readViewpoint(id: string, selector: ViewSelector, signal: AbortSignal, withModel = false) {
  return callBackend<ViewpointResponse>('/mentors/' + encodeURIComponent(id) + '/viewpoint', {
    method: 'POST', signal,
    body: JSON.stringify({...selector, ...(withModel ? selectedAiRuntime() : {})}),
  });
}
export function writeViewWatch(id: string, selector: ViewSelector, action: WatchAction) {
  return callBackend<{ok: boolean}>('/mentors/' + encodeURIComponent(id) + '/view-watch', {
    method: 'POST', body: JSON.stringify({...selector, ...action}),
  });
}
