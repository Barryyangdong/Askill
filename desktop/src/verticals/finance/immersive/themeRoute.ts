/** 题材看板的进出地址（单独一个小文件：题材页引入口按钮时不把看板本身拉进页面包） */
import type { BoardRoute } from "./sceneState.ts";

export const THEME_BOARD_PATH = "/shortline/themes/immersive";
/** 进出题材看板：带上交易日和所选题材；在看板里换了题材，退出就回到题材页的那个题材 */
export const THEME_ROUTE: BoardRoute = {
  board: THEME_BOARD_PATH, page: "/shortline/themes", keys: ["date", "mode", "theme", "themeId", "sampleDate", "themeWindow"],
};
