import { readTradeWorkbook } from "./tradeWorkbook.ts";

self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  self.postMessage(readTradeWorkbook(event.data));
};
