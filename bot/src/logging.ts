// Copies everything the bot prints into a daily log file, for an audit trail of every decision.
// LOG_DIR picks the folder; default D:\obsid\data\logs\bot when D:\obsid\data exists. LOG_DIR=off disables it.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { format } from "node:util";

const dir = process.env.LOG_DIR ?? (existsSync("D:\\obsid\\data") ? "D:\\obsid\\data\\logs\\bot" : "");
if (dir && dir !== "off") {
  mkdirSync(dir, { recursive: true });
  const write = (level: string, args: unknown[]) => {
    const now = new Date();
    const file = join(dir, `bot-${now.toISOString().slice(0, 10)}.log`);
    try {
      appendFileSync(file, `${now.toISOString()} ${level} ${format(...args)}\n`);
    } catch {
      /* never let logging crash the bot */
    }
  };
  for (const level of ["log", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      write(level === "log" ? "INFO" : "ERROR", args);
    };
  }
}
