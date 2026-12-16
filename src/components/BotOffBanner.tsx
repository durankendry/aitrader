// Shown on tabs that need the bot when the bot isn't reachable, so nothing fake ever looks real.
import { OFFICE_URL } from "../lib/office";

export function BotOffBanner({ onRetry, onDemo }: { onRetry: () => void; onDemo: () => void }) {
  return (
    <div className="bot-off" role="alert">
      <div className="bot-off-title">⛔ Bot is OFF. No trading is happening.</div>
      <p>
        The dashboard can't reach the bot at {OFFICE_URL}. Nothing is being bought or sold, and Telegram stays quiet until the bot runs.
        This page checks again every 15 seconds and connects by itself once the bot is up.
      </p>
      <p className="bot-off-how">
        To start it, open PowerShell and run: <code>cd D:\obsid\aitrader\bot</code> then <code>npm start</code>. Keep that window open.
      </p>
      <div className="bot-off-actions">
        <button className="button" onClick={onRetry}>Check again now</button>
        <button className="button secondary" onClick={onDemo}>Show a fake demo instead</button>
      </div>
    </div>
  );
}

export function DemoStripe({ onStop }: { onStop: () => void }) {
  return (
    <div className="demo-stripe" role="status">
      <span>🎭 DEMO: FAKE TRADES. The bot is off and nothing here is real.</span>
      <button className="button secondary" onClick={onStop}>Stop demo</button>
    </div>
  );
}
