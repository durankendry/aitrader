// Connection check: confirms the Alpaca keys work and sends a Telegram test message.
import { Alpaca } from "./alpaca.ts";
import { loadConfig } from "./config.ts";
import { Telegram } from "./telegram.ts";

const cfg = loadConfig();
const alpaca = new Alpaca(cfg.alpaca);
const [acct, clock] = await Promise.all([alpaca.account(), alpaca.clock()]);
console.log(`Alpaca ${cfg.mode.toUpperCase()} OK. Equity $${acct.equity.toFixed(2)}, buying power $${acct.buyingPower.toFixed(2)}.`);
console.log(`Market is ${clock.isOpen ? "OPEN" : "closed"}. Next open ${clock.nextOpen.toLocaleString()}.`);
const bars = await alpaca.bars(cfg.symbols[0]);
console.log(`Market data OK: ${bars.length} recent 5-min bars for ${cfg.symbols[0]}.`);
if (cfg.telegram?.chatId) {
  await new Telegram(cfg.telegram.token, cfg.telegram.chatId).send("✅ AItrader is connected. Send /help for commands.");
  console.log("Telegram test message sent. Check your phone.");
} else {
  console.log("Telegram not set up yet (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).");
}
