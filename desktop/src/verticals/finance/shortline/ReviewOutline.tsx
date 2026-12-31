/** 还没写过时的「写出来有什么」：四行，每行一个问题 */
type Kind = "daily" | "weekly";

const ROWS: Record<Kind, [string, string][]> = {
  daily: [
    ["情绪", "今天处在情绪周期的哪一步，钱赚在哪、亏在哪"],
    ["主线与龙头", "今天是哪条线，最高的几只在不在这条线上"],
    ["资金", "成交额放了还是缩了，钱集中在哪些行业"],
    ["明日验证", "下个交易日看哪几个读数、往哪个方向走，收盘后自动对账"],
  ],
  weekly: [
    ["情绪走势", "这一周情绪往哪边走，和上周比高了还是低了"],
    ["题材轮动", "哪条线走得最久，最高标换了几次"],
    ["验证回看", "这一周写的明日验证，对了几条、错在哪"],
    ["下周看点", "下周看到什么算延续，看到什么算走弱"],
  ],
};

export function ReviewOutline({ kind }: { kind: Kind }) {
  return (
    <>
      <dl className="mt-3 divide-y divide-line border-y border-line">
        {ROWS[kind].map(([name, what]) => (
          <div key={name} className="flex gap-4 py-2 text-body">
            <dt className="w-20 shrink-0 font-medium text-1">{name}</dt>
            <dd className="min-w-0 text-2">{what}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-caption text-2">每个数字都对过数据，点得开出处。</p>
    </>
  );
}
