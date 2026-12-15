import { useState } from "react";
import DashboardTab from "./tabs/DashboardTab";
import PhantomWalletTab from "./tabs/PhantomWalletTab";

const TABS = [
  { id: "dashboard", label: "Dashboard", render: () => <DashboardTab /> },
  { id: "phantom", label: "Phantom Wallet", render: () => <PhantomWalletTab /> },
] as const;

type TabId = (typeof TABS)[number]["id"];

export default function App() {
  const [active, setActive] = useState<TabId>("dashboard");
  const tab = TABS.find((t) => t.id === active)!;

  return (
    <div className="app">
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
