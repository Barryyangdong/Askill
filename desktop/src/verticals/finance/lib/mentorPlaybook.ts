export interface RuleSource {
  date:string; title:string; text:string; url:string; archivePath?:string;
  role:'principle'|'action'|'mistake'|'counter';
}
export interface ManualRule {
  id:string; title:string; question:string; logic:string; limits:string;
  reading?:{basis:'firsthand'|'secondary';question:string;dimensions:import('./mentorViewpoint').MarketGroup[]};
  window:{label:string;sessions:number|null}; status:'tested'|'candidate'|'contested';
  sources:RuleSource[];
  checks:{date:string;question:string;expected:string;observed:string;result:'supported'|'counter'|'unknown';sources:RuleSource[]}[];
}
export interface MentorPlaybook {
  mentorId:string; version:string; rules:ManualRule[];
  episodes:{id:string; title:string; summary:string; sources:RuleSource[]}[];
}
export interface MarketWindowDay {
  date:string; feedback:number|null; promotion:number|null; broken:number|null; acquiredAt:string;
}
export interface MarketWindow {
  current:MarketWindowDay[]; comparison:{days:MarketWindowDay[];matched:boolean;reason:string}|null;
  themes:{name:string;days:{date:string;limitUp:number|null;firstBoards:number|null;previous:number|null;continued:number|null}[]}[];
  note:string;
}
