/**
 * 一份对话的状态机 —— **两个外壳共用**：右上角那个按页问的抽屉，和从底部推上来的控制台。
 *
 * 抽出来是因为这套逻辑里有一半是"看不出来但会出错"的东西（半截回答、换 key 竞态、
 * 后端 session 归属），复制两份迟早会有一份先坏，而且坏了没人看得出来。
 *
 * 🔴 **对话按 key 分开存**：不同页面 / 不同用途的上下文不同，混在一起比不存更让人困惑。
 * 🔴 **没答完的那一轮不落盘、也不进下一轮**：半截回答会被模型当成自己上一轮的完整发言，
 *    而孤零零的提问会被当成还在等回答 —— 它会去答一道被放弃的题。
 * 🔴 **换 key、关面板、组件卸掉都不中止在等的那一轮**：一轮要等几十秒到几分钟，用户会先去看别的。
 *    请求挂在 flights.ts（跟着对话走）：回答到了写回它自己那份对话，不会写进别的对话里；
 *    只有用户点「停止」或清空对话才中止。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flightOf, landedOf, startFlight, stopFlight, subscribeFlights, watchFlight, type FlightEnd } from "./flights.ts";

const CHAT_KEY = "vr-ai-chat:";
const EPOCH_KEY = "vr-ai-epoch:";
/** localStorage 总配额约 5MB，而一轮长回答可能上万字；不设上限迟早写爆，而且是静默失败 */
const MAX_PERSISTED = 40;

/**
 * 回答里带的「动作卡」：要执行的事写清楚（做什么、预计多久、会不会用额度），用户点执行 / 取消。
 * 替代 window.confirm —— 浏览器原生确认框挡住整页、不能写细节，取消后也留不下记录。
 * kind / args 由垂类定义，Core 只负责显示和状态。
 */
export interface AiAction {
  id: string;
  kind: string;
  title: string;
  details: { label: string; value: string }[];
  state: "pending" | "running" | "done" | "cancelled" | "failed";
  /** 执行后的进度 / 结果一句话 */
  progress?: string;
  args?: Record<string, unknown>;
}

/** 一轮发送的结果：纯文字，或者文字 + 动作卡 */
export type AiReply = string | { content: string; actions?: AiAction[] };

export interface AiMsg {
  role: "user" | "assistant";
  content: string;
  /** 回答附带的动作卡（状态会随执行更新，跟着对话一起存） */
  actions?: AiAction[];
  /** 没收完就被中止的回答。**界面照常显示**（用户看得到已经拿到的部分），但不落盘、不进下一轮 */
  partial?: boolean;
}

export type AiSend = (args: { message: string; session: string; signal: AbortSignal; onProgress?: (text: string) => void }) => Promise<AiReply>;

const readText = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null; // 隐私模式 / 配额满时会**抛异常**，不是返回 null
  }
};
const writeText = (k: string, v: string): boolean => {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch {
    return false;
  }
};
const dropText = (k: string): boolean => {
  try {
    localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
};

function loadChat(key: string): AiMsg[] {
  return parseChat(readText(CHAT_KEY + key));
}

function parseChat(raw: string | null): AiMsg[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return []; // 旧版本 / 被手工改坏：当没有，别让页面崩
    return parsed.filter(
      (m): m is AiMsg =>
        !!m && typeof m === "object" && typeof (m as AiMsg).content === "string" &&
        ((m as AiMsg).role === "user" || (m as AiMsg).role === "assistant"),
    );
  } catch {
    return [];
  }
}

/**
 * 只保留**完整的轮次**。partial 的回答要连同它前面那条提问一起丢 ——
 * 只丢回答会留下一个孤立的提问，模型在 history 里看到连续两条用户发言，
 * 会把那个被放弃的问题当成还在等答案。
 */
export function completeTurns(msgs: AiMsg[]): AiMsg[] {
  const out: AiMsg[] = [];
  for (const m of msgs) {
    if (m.partial) {
      if (out.length && out[out.length - 1]?.role === "user") out.pop();
      continue;
    }
    out.push(m);
  }
  return out;
}

/**
 * 删掉一份对话的全部痕迹（连同它还在等的那一轮）。
 * 🔴 由这里导出、而不是让调用方自己拼 `"vr-ai-chat:" + id` —— 键的前缀只有一处定义，
 *    否则删的时候少删一个（比如 epoch），下次新建同名对话会**继承上一条的后端线程**。
 */
export function dropChat(key: string): void {
  // 🔴 它还有一轮在等回答就先停掉：不停的话回答到了会重新写出这份内容 —— 目录里已经没有它，看不到也删不掉
  stopFlight(key);
  dropText(CHAT_KEY + key);
  dropText(EPOCH_KEY + key);
}

export function saveChat(key: string, msgs: AiMsg[]): boolean {
  const keep = completeTurns(msgs);
  if (!keep.length) {
    return dropText(CHAT_KEY + key);
  }
  return writeText(CHAT_KEY + key, JSON.stringify(keep.slice(-MAX_PERSISTED)));
}

/** 等回答时界面上的样子：提问后面跟一个空的、没答完的回答 */
const waitingTurn = (question: string): AiMsg[] => [{ role: "user", content: question }, { role: "assistant", content: "", partial: true }];

/**
 * 一轮结束后消息列表该是什么样。
 * - 答完了：把末尾那个空回答换成正文；列表里没有这一轮（界面中途换过、又回来）就整轮接在后面；
 * - 没答成 / 被停掉：去掉空回答和它前面那条提问 —— 只删回答会留下孤立的提问，下一轮就是连续两条用户发言。
 */
export function settleTurn(msgs: AiMsg[], end: FlightEnd): AiMsg[] {
  const last = msgs[msgs.length - 1];
  const waiting = !!last && last.role === "assistant" && !!last.partial && !last.content;
  if (end.type !== "reply") return waiting ? msgs.slice(0, msgs[msgs.length - 2]?.role === "user" ? -2 : -1) : msgs;
  const answer: AiMsg = { role: "assistant", content: end.reply, ...(end.actions ? { actions: end.actions } : {}) };
  if (waiting) return [...msgs.slice(0, -1), answer];
  return [...msgs, { role: "user", content: end.question }, answer];
}

/**
 * 结束时没有界面在看这份对话：答完的那一轮直接接到存着的记录后面（没答成的不留痕迹）。
 * 返回 false = 回答到了却没能存下（存储写不进去）：外壳据此不报「回答好了」，改成说明原因（flights.ts 的 LOST_REPLY）
 */
export function keepTurn(key: string, end: FlightEnd): boolean {
  if (end.type !== "reply") return true;
  return !!key && saveChat(key, settleTurn(loadChat(key), end));
}

const sameMsg = (a: AiMsg, b: AiMsg) => a.role === b.role && a.content === b.content;

/**
 * 两个标签页开着同一份对话时，各自整份写回会互相覆盖：A 存了一轮，B 拿着旧列表再存一轮，A 那轮就没了
 * （Codex 审计 2026-10-09 D1）。⇒ 存储里的那份为底，接上本页在 base（上次和存储对齐时本页的完整轮次）之后新增的消息。
 * 本页不是在 base 上往后加（清空了、内容换了）⇒ 返回 null，以本页为准。
 */
export function mergeChat(disk: AiMsg[], base: AiMsg[], mine: AiMsg[]): AiMsg[] | null {
  // mine 里哪些位置是完整轮次（与 completeTurns 同一规则），好找到 base 最后一条在 mine 里的位置
  const kept: number[] = [];
  mine.forEach((m, i) => {
    if (m.partial) { if (kept.length && mine[kept[kept.length - 1]!]?.role === "user") kept.pop(); return; }
    kept.push(i);
  });
  if (kept.length < base.length || !base.every((m, i) => sameMsg(m, mine[kept[i]!]!))) return null;
  const cut = base.length ? kept[base.length - 1]! + 1 : 0;
  return [...disk, ...mine.slice(cut)];
}

/** 本页上次和存储对齐的那一刻：存储里的原文，以及本页当时的完整轮次 */
export interface ChatSync { key: string; text: string | null; turns: AiMsg[] }

export function chatSyncOf(key: string, msgs: AiMsg[]): ChatSync {
  return { key, text: readText(CHAT_KEY + key), turns: completeTurns(msgs) };
}

/** 落盘：存储自上次对齐后被别的标签页改过就先合并。返回该显示的消息、存没存上、新的对齐点 */
export function persistChat(key: string, sync: ChatSync, msgs: AiMsg[]): { msgs: AiMsg[]; saved: boolean; sync: ChatSync } {
  const disk = readText(CHAT_KEY + key);
  const out = sync.key === key && disk !== sync.text ? mergeChat(parseChat(disk), sync.turns, msgs) ?? msgs : msgs;
  const saved = saveChat(key, out);
  // 🔴 没存上就**不挪对齐点**:挪了的话,没存上的那几轮会被下一次合并当成「早已在存储里」,
  //    别的标签页一写,它们就从界面和存储里一起消失(审计第二轮,D1 修复引入)
  // 🔴 没存上也**不把合并结果交回去**:对齐点没动,合并结果再进下一次保存,别的标签页那轮会被再并一遍
  //    (T0,B1,A1 → T0,B1,B1,A1),每次都是新数组,界面跟着一直刷新(Codex 审计第三轮 D4)。等存上了再显示合并结果
  return saved ? { msgs: out, saved, sync: chatSyncOf(key, out) } : { msgs, saved, sync };
}

/**
 * 清空一份对话的存储，并把后端线程编号换成 next。编号存下了才返回 true。
 * 🔴 编号没存下就不能算清空：刷新后读回旧编号，下一次提问又接回清空前那条后端线程，
 *    模型把清掉的内容带回上下文（Codex 审计第三轮 D5）。
 *    存储满了时，先删掉这份对话腾出地方再写一次；还写不进去就把对话原样放回去。
 */
export function clearChatStorage(key: string, next: number): boolean {
  const epochKey = EPOCH_KEY + key, chatKey = CHAT_KEY + key;
  if (!writeText(epochKey, String(next))) {
    const before = readText(chatKey);
    dropText(chatKey);
    if (!writeText(epochKey, String(next))) {
      if (before !== null) writeText(chatKey, before);
      return false;
    }
  }
  dropText(chatKey);
  return true;
}

/**
 * 清空用的新线程编号：取本页记着的和存储里的较大那个再加一。
 * 🔴 只按本页的加一：两个标签页开着同一份对话，A 清空（编号 1）又聊了一轮，B 再清空还是从 0 加到 1，
 *    B 的下一问接上 A 刚聊过的那条后端线程（第四轮审计 D3）。
 */
export function nextEpoch(key: string, current: number): number {
  return Math.max(current, Number(readText(EPOCH_KEY + key) ?? 0) || 0) + 1;
}

/**
 * 对话 key → 后端 session id。后端只收 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，
 * 而 key 里有 `/`、中文、各种代码。
 * 🔴 **带哈希**，不是单纯替换非法字符：`/a/b` 与 `/a-b` 替换后会撞成同一个 session，
 *    那就是两份对话共用后端一条线程 —— 而界面上看不出来。
 * `epoch` 让「清空对话」在后端也真的换一条线程（否则清了界面，模型还记着）。
 */
export function sessionId(key: string, epoch: number): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const slug = key.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40);
  return `p${h.toString(36)}-${slug || "x"}-${epoch}`.slice(0, 64);
}

export interface AiChat {
  recoverableQuestion: string | null;
  progress: string | null;
  /** 在等的这一问是什么时候发出去的（毫秒时间戳）；没在等是 null */
  waitingSince: number | null;
  msgs: AiMsg[];
  /**
   * `msgs` 现在属于哪个 key。
   * 🔴 换 key 之后有**一帧** `msgs` 还是上一份的（state 下一帧才生效）。调用方拿 msgs 去做
   *    「记进目录」「生成标题」这类事之前，必须先用它对一下 ——
   *    真踩过：点「新对话」之后，新的那条被写上了**上一条的标题**。
   */
  key: string;
  loading: boolean;
  err: string | null;
  info: string | null;
  /** 发一条；`decorate` 让调用方在真正发出去之前给消息加上下文（界面上仍显示原话） */
  submit: (text: string, decorate?: (q: string) => string) => Promise<void>;
  clear: () => void;
  /** 用户自己停掉在等的那一轮（点「停止」时调；换页、关面板不调，那一轮照常等完） */
  abort: () => void;
  /** 改一张动作卡的状态（执行 / 取消 / 进度） */
  updateAction: (actionId: string, patch: Partial<AiAction>) => void;
}

/**
 * `title` = 这份对话在界面上叫什么（回答好了要提醒时用）；不给就不带名字。
 */
export function useAiChat(key: string, send: AiSend, title = ""): AiChat {
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(epoch);
  epochRef.current = epoch;
  /**
   * key 与消息**放在同一个 state 里原子更新**。分成 msgs + 一个记录归属的 ref 的话，
   * 换 key 那一帧 ref 已指向新 key 而 msgs 还是旧的（setState 下一帧才生效），
   * 落盘守卫会误放行，把上一份对话写进这一份的键、覆盖掉它本来存着的。
   */
  const [chat, setChat] = useState<{ key: string; msgs: AiMsg[] }>(() => ({ key, msgs: key ? loadChat(key) : [] }));
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [recoverableQuestion, setRecoverableQuestion] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  /** 这份对话正在等的那一轮（flights.ts）。在不在等只看它：它是同步的，同一事件里连点两次也只发一遍 */
  const flight = useSyncExternalStore(subscribeFlights, () => flightOf(key), () => undefined);
  const loading = !!flight;
  const keyRef = useRef(key);
  keyRef.current = key;
  const sendRef = useRef(send);
  sendRef.current = send;
  const titleRef = useRef(title);
  titleRef.current = title;
  /** 本页上次和存储对齐的那一刻（见 persistChat） */
  const synced = useRef<ChatSync>({ key: "", text: null, turns: [] });

  const setMsgs = useCallback(
    (updater: AiMsg[] | ((prev: AiMsg[]) => AiMsg[])) =>
      setChat((c) => ({ key: c.key, msgs: typeof updater === "function" ? updater(c.msgs) : updater })),
    [],
  );

  // 换 key = 换一份对话：把这一份存着的读进来。上一份在等的那一轮不打断，结果到了写回它自己那里（flights.ts）
  useEffect(() => {
    setInfo(null);
    setEpoch(Number(readText(EPOCH_KEY + key) ?? 0) || 0);
    const loaded = key ? loadChat(key) : [];
    synced.current = chatSyncOf(key, loaded);
    // 这份对话还有一轮在等（问完去了别处又回来）：接着显示在等；上一轮没答成、当时没人在看：现在说出来
    const flying = flightOf(key), late = landedOf(key);
    setChat({ key, msgs: flying ? [...loaded, ...waitingTurn(flying.question)] : loaded });
    setErr(late && !late.ok ? late.error ?? "对话失败" : null);
    setRecoverableQuestion(flying ? flying.question : late && !late.ok ? late.question : null);
    return watchFlight(key, (end) => {
      if (end.type === "reply") {
        // 🔴 先落盘再改界面：回答到的这一刻组件要是正好在卸掉（用户刚点了别的页面），改界面的那次更新不会生效，
        //    只靠下面的落盘 effect 的话这一轮就丢了
        const shown = chatRef.current;
        if (key && shown.key === key) {
          const r = persistChat(key, synced.current, settleTurn(shown.msgs, end));
          synced.current = r.sync;
          setChat({ key, msgs: r.msgs });
        } else if (key) {
          // 换 key 的那一帧界面还是上一份对话：直接接到存储里，再照存储显示；存不下也要显示出来（下面的落盘 effect 会提示没存上）
          const saved = keepTurn(key, end);
          const stored = loadChat(key);
          synced.current = chatSyncOf(key, stored);
          setChat({ key, msgs: saved ? stored : settleTurn(stored, end) });
        } else setChat((c) => (c.key === key ? { key, msgs: settleTurn(c.msgs, end) } : c));
        setRecoverableQuestion(null);
        return;
      }
      setChat((c) => (c.key === key ? { key, msgs: settleTurn(c.msgs, end) } : c));
      setRecoverableQuestion(end.question);
      if (end.type === "failed") setErr(end.error);
      else { setErr(null); setInfo("已停止等待，并已请求中止本轮。已启动的后台研究需在研究页单独取消。"); }
    });
  }, [key]);

  // 落盘。守卫见上面 chat state 的注释：换 key 那一帧 chat.key 仍是旧值，与 key 不等
  useEffect(() => {
    if (!key || chat.key !== key) return;
    // 另一个标签页在这之间存过同一份对话：并进来再存，并把合并结果显示出来（下一次这里看到存储没再变，就只是照存）
    const r = persistChat(key, synced.current, chat.msgs);
    synced.current = r.sync;
    if (r.msgs !== chat.msgs) setChat({ key, msgs: r.msgs });
    setStorageWarning(!r.saved
      ? "浏览器存储空间不足或不可用，本次聊天未能保存。请先复制重要内容，再刷新或关闭页面。"
      : completeTurns(r.msgs).length > MAX_PERSISTED
        ? "此对话仅在浏览器保留最近 20 轮。重要结论请及时存进研究记录或复制备份。"
        : null);
  }, [key, chat]);

  /** 用户自己停掉这一轮。消息列表和提示由上面登记的 watchFlight 回调改 */
  const abort = useCallback(() => { stopFlight(keyRef.current); }, []);

  const clear = useCallback(() => {
    // 后端也换一条线程：只清界面的话，模型还记着刚才聊过什么。新编号**先存下**再清，存不下就不清、说清楚
    const next = nextEpoch(keyRef.current, epochRef.current);
    if (!clearChatStorage(keyRef.current, next)) {
      setErr("浏览器存储写不进去，这次没有清空：清了的话，刷新页面后模型还会接着用刚才的对话。请先释放浏览器存储（比如删掉别的对话）再试。");
      return;
    }
    stopFlight(keyRef.current);
    setErr(null);
    setInfo(null);
    setMsgs([]); // 存储里已经删了；落盘那边见空数组也只是再删一次
    setRecoverableQuestion(null);
    setEpoch(next);
  }, [setMsgs]);

  const session = useMemo(() => sessionId(key, epoch), [key, epoch]);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const submit = useCallback(
    async (text: string, decorate?: (q: string) => string) => {
      const q = text.trim();
      const startedKey = keyRef.current;
      // 换对话的那一帧界面上还是上一份：这时发出去会把这一问接到别的对话下面，不发
      if (!q || flightOf(startedKey) || chatRef.current.key !== startedKey) return;
      // 这一轮要用的东西现在就定下来：它可能比这个组件活得久（换页、关面板都不打断）
      const message = decorate ? decorate(q) : q, startedSession = sessionRef.current, run = sendRef.current;
      setErr(null);
      setInfo(null);
      setMsgs((m) => [...m, ...waitingTurn(q)]);
      setRecoverableQuestion(q);
      await startFlight({
        key: startedKey, title: titleRef.current, question: q,
        run: (signal, onProgress) => run({ message, session: startedSession, signal, onProgress }),
        keep: (end) => keepTurn(startedKey, end),
      });
    },
    [setMsgs],
  );

  const updateAction = useCallback((actionId: string, patch: Partial<AiAction>) => {
    setMsgs((m) => m.map((msg) => msg.actions?.some((a) => a.id === actionId)
      ? { ...msg, actions: msg.actions.map((a) => (a.id === actionId ? { ...a, ...patch } : a)) }
      : msg));
  }, [setMsgs]);

  return { updateAction, msgs: chat.msgs, key: chat.key, loading, recoverableQuestion: loading ? null : recoverableQuestion, progress: flight?.progress ?? null, waitingSince: flight?.startedAt ?? null, err, info: [storageWarning, info].filter(Boolean).join(" ") || null, submit, clear, abort };
}
