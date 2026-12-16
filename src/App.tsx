import { useState } from "react";
import DashboardTab from "./tabs/DashboardTab";
import PhantomWalletTab from "./tabs/PhantomWalletTab";
import OfficeTab from "./tabs/OfficeTab";
import LiveTab from "./tabs/LiveTab";

const TABS = [
  { id: "live", label: "Live", render: () => <LiveTab /> },
  { id: "dashboard", label: "Dashboard", render: () => <DashboardTab /> },
  { id: "office", label: "KenAI Office", render: () => <OfficeTab /> },
  { id: "phantom", label: "Phantom Wallet", render: () => <PhantomWalletTab /> },
] as const;

type TabId = (typeof TABS)[number]["id"];

export default function App() {
  const [active, setActive] = useState<TabId>("live");
  const tab = TABS.find((t) => t.id === active)!;

  return (
    <div className={active === "office" || active === "live" ? "app wide" : "app"}>
      <header className="app-header">
        <h1>AItrader</h1>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === active}
              className={t.id === active ? "tab active" : "tab"}
              onClick={() => setActive(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main role="tabpanel">{tab.render()}</main>
    </div>
  );
}
