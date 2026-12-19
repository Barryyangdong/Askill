// 题材名的亲疏:对话助手「盘面速查」按点名的题材对上盘面里的题材时用。这个文件不带别的依赖

/** 两个字、单拿出来说不清是哪条线的词:「消费」不是「消费电子」,「科技」不是「量子科技」。这些只认一模一样 */
const VAGUE = new Set(["AI", "消费", "科技", "安全", "网络", "数据", "电子", "能源", "材料", "设备", "服务", "智能", "信息", "经济", "产业", "工业", "数字", "金融", "概念", "国产", "出口", "制造", "技术", "系统", "平台", "应用", "资源", "基建"]);

/**
 * 两个题材名是不是同一条线。涨停原因和消息里的叫法常常差一截:
 * 短的是长的开头或结尾(「半导体」和「半导体设备」、「机器人」和「人形机器人」、「芯片」和「存储芯片」、「海南自贸」和「海南自贸港」);
 * 或者一样长、五个字以上、只差最后一个字(「海南自贸港」和「海南自贸区」)。一个字的、和上面那些泛词,只认一模一样。
 */
export function kinTheme(a: string, b: string): boolean {
  if (a === b) return true;
  const x = [...a], y = [...b];
  const [s, l] = x.length <= y.length ? [a, b] : [b, a];
  const n = Math.min(x.length, y.length);
  if (n < 2 || VAGUE.has(s)) return false;
  if (l.startsWith(s) || l.endsWith(s)) return true;
  return n >= 5 && x.length === y.length && x.slice(0, -1).join("") === y.slice(0, -1).join("");
}
