import { useId } from "react";

/** 只取指标带已有的历史序列。空值断线，每条线用自己的范围，不能横向比较绝对高度。 */
export function BandTrace({ label, values }: {label: string; values: (number | null | undefined)[]}) {
  const id = useId();
  const recent = values.slice(-15);
  const valid = recent.filter((x): x is number => x != null && Number.isFinite(x));
  if (valid.length < 3) return null;
  const low = Math.min(...valid), range = Math.max(...valid)-low;
  const x = (i:number) => 60*i/(recent.length-1);
  const y = (v:number) => range ? 18-(v-low)/range*16 : 10;
  const runs:string[]=[];
  recent.forEach((v,i)=>{
    if (v==null || !Number.isFinite(v)) return;
    const prev=recent[i-1];
    if (prev==null || !Number.isFinite(prev)) runs.push("M"+x(i)+" "+y(v));
    else runs[runs.length-1]+=" L"+x(i)+" "+y(v);
  });
  return <svg className="band-trace" viewBox="-1 0 63 21" role="img" aria-label={label+"近"+recent.length+"期走势"}>
    <title>{label + " · 近" + recent.length + "期趋势，缺测断开"}</title>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="20" gradientUnits="userSpaceOnUse">
      <stop stopColor="currentColor" stopOpacity=".33"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
    </linearGradient></defs>
    {runs.map((line,i)=><g key={i}>
      <path d={line+" V21 H"+line.slice(1).split(" ")[0]+"Z"} fill={"url(#"+id+")"}/>
      <path d={line} fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.45"/>
    </g>)}
  </svg>;
}
