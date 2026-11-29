import "./playerDistributions.css";

const countFormat = new Intl.NumberFormat("zh-CN");
const percentFormat = new Intl.NumberFormat("zh-CN", {style:"percent", minimumFractionDigits:2, maximumFractionDigits:2});

interface Props {
  title: string;
  rows: {label:string; count:number}[];
  population: number;
  onSelect?: (index:number) => void;
}

export function PlayerDistribution({title, rows, population, onSelect}:Props) {
  const valid = rows.reduce((sum,row) => sum + row.count, 0);
  const largest = Math.max(0, ...rows.map(row => row.count));
  return <section className="player-distribution">
    <h3>{title}</h3>
    <p className="distribution-coverage"><span>有效 {countFormat.format(valid)} 人</span><span>缺失 {countFormat.format(population-valid)} 人</span></p>
    <table aria-label={title}><thead><tr><th scope="col">区间</th><th scope="col">人数</th><th scope="col">占有效样本</th></tr></thead>
      <tbody>{rows.map(({label,count},i) => {
        const share = valid ? count/valid : null;
        return <tr key={label} data-peak={count>0 && count===largest}>
          <th scope="row"><div className="distribution-range"><span>{label}</span><span className="distribution-track" aria-hidden="true"><i style={{width:(100*(share??0))+"%"}}/></span></div></th>
          <td>{onSelect?<button type="button" aria-label={label+"，查看 "+count+" 人"} onClick={()=>onSelect(i)}>{countFormat.format(count)}</button>:countFormat.format(count)}</td>
          <td>{share===null?"—":percentFormat.format(share)}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}
