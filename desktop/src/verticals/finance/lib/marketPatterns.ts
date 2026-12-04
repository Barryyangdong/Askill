/** 全市场报价扫描（盯盘的覆盖率、健康度）的界面类型。经典战法（pattern lab）2026-12-04 删掉后只剩这些。 */
export interface MarketScanView {running:boolean;error:string|null;completed_at:string|null;duration_ms:number|null;cycle:number;repaired:number;source:string;scope_note:string;matched:number;coverage:{markets?:{sh:number;sz:number;bj:number};expected:number|null;listed:number;inventory_complete:boolean;fresh:number;stale:number;unknown:number;missing:number;fresh_ratio:number|null};rows:{symbol:string;name:string;price:number|null;pct:number|null;quote_time:string;age_ms:number|null}[]}

export interface MarketScanView {cadence_ms:number;alerts?:{ts:string;code:string;name:string;kind:string;msg:string}[]}

export interface MarketScanView {health?:MarketHealthData}

export interface MarketDayAcceptance {status:'passed'|'failed'|'pending'|'unconfirmed';expected_slots:number;assessed_slots:number;covered_slots:number;slot_ratio:number|null;max_gap_seconds:number;gaps:{from:string;to:string;seconds:number}[]}
export interface MarketHealthData {
 acceptance?:MarketDayAcceptance;
 cycles:number;failures:number;p95_ms:number|null;lowest_fresh_ratio:number|null;
 first_at:string|null;last_at:string|null;error:string|null;
 rows:{started_at:string;finished_at:string;duration_ms:number;error:string|null;expected:number|null;fresh:number;stale:number;missing:number;unknown:number;repaired:number}[];
}

