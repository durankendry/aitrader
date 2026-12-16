// Prints the chat id of whoever messaged your bot, so you can put it in TELEGRAM_CHAT_ID.
import { Telegram } from "./telegram.ts";
import "./config.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("Set TELEGRAM_BOT_TOKEN in bot/.env first.");
  process.exit(1);
}
const updates = await Telegram.recentChats(token);
const chats = new Map<number, string>();
for (const u of updates) if (u.message) chats.set(u.message.chat.id, u.message.chat.username || u.message.chat.first_name || u.message.chat.title || "");
if (chats.size === 0) console.log("No messages yet. Open your bot in Telegram, send it \"hi\", then run this again.");
for (const [id, name] of chats) console.log(`TELEGRAM_CHAT_ID=${id}   (${name})`);
