/**
 * 行业全名。东财涨停、炸板、跌停池里的行业最多给四个字,长的被截成半截(「计算机设」「汽车零部」),补全;
 * 名字尾巴上的「Ⅱ」是行业分级的记号,去掉。认不出的原样返回。
 * 给 AI 的资料用这一份,页面用 desktop/src/verticals/finance/shortline/sectorName.ts;两份要一样,shortline_review.test.ts 守着。
 */
export const SECTOR_NAMES = [
  "农产品加工", "非金属材料", "金属新材料", "光学光电子", "电子化学品", "汽车零部件", "摩托车及其他", "家电零部件", "调味发酵品", "房地产开发", "房地产服务",
  "互联网电商", "本地生活服务", "旅游及景区", "国有大型银行", "股份制银行", "工程咨询服务", "其他电源设备", "自动化设备", "计算机设备", "炼化及贸易",
];
const BY_CUT = new Map(SECTOR_NAMES.map((name) => [name.slice(0, 4), name]));

export const sectorName = (s: string): string => BY_CUT.get(s) ?? s.replace(/Ⅱ$/, "");
