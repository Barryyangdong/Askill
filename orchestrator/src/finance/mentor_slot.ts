/**
 * 一篇看盘写在什么时候、往后看的是哪一段:收盘后写的看明天,盘中写的看今天剩下的。写提示词和页面标题共用。
 * 原来不分时候一律写「明天」:中午写的 7 篇里「明天」几十处,「下午」一处都没有。
 */
const LIVE = /^(?:09|1[0-4]):\d\d$/;
/** 盘中的截面(09:25 到 14:00);15:00 那张已经收盘了 */
export const isLiveSlot = (slot: string): boolean => LIVE.test(slot);
export const aheadOf = (slot: string): string => !isLiveSlot(slot) ? "明天" : slot === "11:30" ? "下午" : slot >= "14:00" ? "尾盘" : "今天接下来";
