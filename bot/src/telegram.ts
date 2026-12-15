// Telegram bot: sends alerts and reads commands, only from the configured chat.
export interface TgUpdate { update_id: number; message?: { chat: { id: number; type: string; title?: string; username?: string; first_name?: string }; text?: string } }

export class Telegram {
  private offset = 0;
  constructor(private token: string, private chatId: string) {}

  private async api<T>(method: string, body: object): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
    return j.result;
  }

  async send(text: string): Promise<void> {
    try {
      await this.api("sendMessage", { chat_id: this.chatId, text });
    } catch (e) {
      console.error("Telegram send failed:", e instanceof Error ? e.message : e);
    }
  }

  /** Long-polls for new commands from the owner's chat. Messages from anyone else are ignored. */
  async commands(timeoutSec = 20): Promise<string[]> {
    const updates = await this.api<TgUpdate[]>("getUpdates", { offset: this.offset, timeout: timeoutSec });
    const out: string[] = [];
    for (const u of updates) {
      this.offset = u.update_id + 1;
      if (u.message && String(u.message.chat.id) === this.chatId && u.message.text) out.push(u.message.text.trim());
    }
    return out;
  }

  static async recentChats(token: string): Promise<TgUpdate[]> {
    const t = new Telegram(token, "");
    return t.api<TgUpdate[]>("getUpdates", { timeout: 0 });
  }
}
