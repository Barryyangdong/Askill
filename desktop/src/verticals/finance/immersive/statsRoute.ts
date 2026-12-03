/** 历史与统计看板、今日看板的进出地址（单独一个小文件：页面引入口按钮时不把看板本身拉进页面包） */
import type { BoardRoute } from "./sceneState.ts";

export const STATS_BOARD_PATH = "/shortline/stats/immersive";
/** 退出默认回到近 5 天那一章；看板里停在某一章的场景上退出，就回到那一章（见 StatsImmersive） */
export const STATS_ROUTE: BoardRoute = { board: STATS_BOARD_PATH, page: "/shortline/weekly", keys: ["date", "mode"] };

export const TODAY_BOARD_PATH = "/watch/immersive";
export const TODAY_ROUTE: BoardRoute = { board: TODAY_BOARD_PATH, page: "/watch", keys: ["date", "mode"] };
