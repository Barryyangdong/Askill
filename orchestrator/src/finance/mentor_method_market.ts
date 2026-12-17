
export interface ThemeSample {
  name:string; count:number; previous:number|null; continued:number|null;
  members:{name:string;code:string}[];
}
export interface MethodSamples {
  themes?:ThemeSample[];
  dragons?:{code:string;net:number}[];
  daily?:string[];
  minute?:string[];
}
