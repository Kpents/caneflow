import { useEffect, useState, type FormEvent } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  LayoutDashboard,
  BookOpen,
  ShoppingBag,
  Receipt,
  Boxes,
  Factory,
  ChartNoAxesCombined,
  Users,
  Settings,
  Leaf,
  PanelLeftClose,
  Menu,
  Sun,
  Moon,
  ArrowUpRight,
  ArrowDownLeft,
  Download,
  Plus,
  Search,
  ChevronRight,
  ArrowRight,
  LogIn,
  X,
  Wallet,
  CircleHelp,
} from "lucide-react";
import type { Session } from "@supabase/supabase-js";
import { Button } from "./components/ui/button";
import { filteredTransactions, money, periods, type Period } from "./lib/demo";
import { supabase } from "./lib/supabase";
import { Logo } from "./components/Logo";
import Accounting from "./features/accounting/Accounting";

const modules = [
  { name: "Overview", path: "/", icon: LayoutDashboard, phase: 1 },
  { name: "Accounting", path: "/accounting", icon: BookOpen, phase: 2 },
  { name: "Sales", path: "/sales", icon: ShoppingBag, phase: 3 },
  { name: "Purchases & expenses", path: "/purchases", icon: Receipt, phase: 3 },
  { name: "Inventory", path: "/inventory", icon: Boxes, phase: 4 },
  { name: "Manufacturing", path: "/manufacturing", icon: Factory, phase: 4 },
  { name: "Reports", path: "/reports", icon: ChartNoAxesCombined, phase: 5 },
  { name: "Payroll & team", path: "/payroll", icon: Users, phase: 6 },
  { name: "Settings", path: "/settings", icon: Settings, phase: 6 },
];

export default function App() {
  const [dark, setDark] = useState(
    () => localStorage.getItem("caneflow-theme") === "dark",
  );
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!supabase);
  const [notice, setNotice] = useState("");
  const location = useLocation();
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    localStorage.setItem("caneflow-theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (active) {
          setSession(data.session);
          setAuthReady(true);
          if (error) setNotice("Could not restore sign-in. Please try again.");
        }
      })
      .catch(() => {
        if (active) {
          setAuthReady(true);
          setNotice("Authentication is temporarily unavailable.");
        }
      });
    const { data } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      setAuthReady(true);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);
  useEffect(() => {
    setMobile(false);
  }, [location.pathname]);
  useEffect(() => {
    if (!mobile) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobile(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [mobile]);
  const isWorkspace = location.pathname === "/workspace";
  return (
    <div className={`app ${collapsed ? "collapsed" : ""}`}>
      <a
        href="#main"
        className="skip"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
          document.getElementById("main")?.scrollIntoView();
        }}
      >
        Skip to content
      </a>
      {mobile && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <aside
        className={mobile ? "sidebar open" : "sidebar"}
        aria-label="Main navigation"
      >
        <div className="brand">
          <Logo className="sidebar-logo" />
          <div className="nav-label">
            <strong>
              CaneFlow<span className="brand-dot">.</span>
            </strong>
            <small>BUSINESS MANAGEMENT BY SOCANE</small>
          </div>
          <button
            className="mobile-close"
            aria-label="Close menu"
            onClick={() => setMobile(false)}
          >
            <X size={18} />
          </button>
        </div>
        <div className="company">
          <span className="company-avatar">
            <span className="company-status" />
          </span>
          <div className="nav-label">
            <b>SoCane</b>
            <small>Accra, Ghana</small>
          </div>
          <ChevronRight className="nav-label" size={15} />
        </div>
        <p className="nav-heading nav-label">WORKSPACE</p>
        <nav>
          {modules.map(({ name, path, icon: Icon, phase }) => (
            <NavLink key={path} to={path} end title={name}>
              <Icon size={19} />
              <span className="nav-label">{name}</span>
              {phase > 2 && (
                <span
                  aria-hidden="true"
                  className="nav-label phase-dot"
                  title={`Planned for Phase ${phase}`}
                >
                  ·
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="help nav-label">
            <CircleHelp size={19} />
            <b>
              A stronger business,
              <br />
              one day at a time.
            </b>
            <p>Business management by SoCane</p>
          </div>
          <button
            className="sidebar-toggle"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeftClose size={18} />
            <span className="nav-label">Collapse sidebar</span>
          </button>
        </div>
      </aside>
      <div className="body">
        <header className="topbar">
          <div className="breadcrumb">
            <Button
              variant="ghost"
              size="icon"
              className="mobile-menu"
              aria-label="Open menu"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </Button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <b>
              {modules.find((m) => m.path === location.pathname)?.name ||
                (isWorkspace ? "Business workspace" : "Sign in")}
            </b>
          </div>
          <div className="top-actions">
            <span className="country">
              GHS <span>· Ghana</span>
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={dark ? "Use light mode" : "Use dark mode"}
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun size={19} /> : <Moon size={19} />}
            </Button>
            <Button variant="outline" asChild>
              <NavLink to="/workspace">
                <LogIn size={16} />
                {session ? "Workspace" : "Sign in"}
              </NavLink>
            </Button>
            <Logo className="header-logo" label="SoCane company logo" />
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {!isWorkspace && (
            <div className="demo-banner">
              <span className="demo-pill">DEMO WORKSPACE</span>
              <span>
                Explore with synthetic data. No real company records or live
                accounting.
              </span>
            </div>
          )}
          {notice && (
            <div role="status" className="notice">
              {notice}
              <button
                aria-label="Dismiss notification"
                onClick={() => setNotice("")}
              >
                <X size={16} />
              </button>
            </div>
          )}
          <Routes>
            <Route path="/" element={<Dashboard onAction={setNotice} />} />
            <Route path="/accounting" element={<Accounting />} />
            {modules.slice(2).map((m) => (
              <Route
                key={m.path}
                path={m.path}
                element={<Planned name={m.name} phase={m.phase} />}
              />
            ))}
            <Route
              path="/workspace"
              element={
                <Workspace
                  session={session}
                  ready={authReady}
                  onNotice={setNotice}
                />
              }
            />
            <Route
              path="*"
              element={<Planned name="Page not found" phase={0} />}
            />
          </Routes>
          <footer>
            <span>
              <Logo className="footer-logo" label="SoCane" /> CaneFlow{" "}
              <span>· Business management by SoCane</span>
            </span>
            <span>
              Phase 2 preview <i /> All amounts in GHS
            </span>
          </footer>
        </main>
      </div>
    </div>
  );
}

function Dashboard({ onAction }: { onAction: (s: string) => void }) {
  const [period, setPeriod] = useState<Period>("This month");
  const [search, setSearch] = useState("");
  const data = periods[period];
  const rows = filteredTransactions(period, search);
  const chart = data.chart.map(([name, revenue, expenses]) => ({
    name,
    revenue,
    expenses,
  }));
  function exportCSV() {
    const header =
      "Reference,Date,Description,Payment method,Amount GHS,Status\n";
    const csv =
      header +
      rows
        .map((t) =>
          [t.id, t.date, t.name, t.method, t.amount, t.status].join(","),
        )
        .join("\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "caneflow-demo-transactions.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onAction(
      "Exported the visible synthetic transactions. This is not a financial report.",
    );
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">YOUR BUSINESS AT A GLANCE</p>
          <h1>Business overview</h1>
          <p>A clear view of your finances, from cane to cash.</p>
        </div>
        <div className="heading-actions">
          <label className="period">
            <span className="sr-only">Date range</span>
            <select
              aria-label="Date range"
              value={period}
              onChange={(e) => setPeriod(e.target.value as Period)}
            >
              {Object.keys(periods).map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <Button
            onClick={() =>
              onAction(
                "Transaction entry arrives in Phase 3, after the accounting engine is validated. Nothing has been created.",
              )
            }
          >
            <Plus size={17} />
            New transaction
          </Button>
        </div>
      </div>
      <div className="section-kicker">
        <span>{data.label}</span>
        <span>Synthetic snapshot · not ledger-derived</span>
      </div>
      <section className="metrics" aria-label="Financial summary">
        {[
          {
            title: "Total revenue",
            value: data.revenue,
            note: "Sales across all channels",
            icon: ArrowUpRight,
          },
          {
            title: "Gross profit",
            value: data.gross,
            note: "Revenue less production costs",
            icon: ChartNoAxesCombined,
          },
          {
            title: "Net profit",
            value: data.net,
            note: "After operating expenses",
            icon: ArrowUpRight,
          },
          {
            title: "Total expenses",
            value: data.revenue - data.net,
            note: "Includes cost of goods sold",
            icon: ArrowDownLeft,
          },
        ].map(({ title, value, note, icon: Icon }, i) => (
          <article
            className={`metric ${i === 0 ? "featured" : ""}`}
            key={title}
          >
            <div>
              <span>{title}</span>
              <Icon size={18} />
            </div>
            <strong>{money(value)}</strong>
            <small>{note}</small>
          </article>
        ))}
      </section>
      <section className="chart-grid">
        <article className="panel revenue">
          <div className="panel-heading">
            <div>
              <h2>Revenue & expenses</h2>
              <p>How your business is performing</p>
            </div>
            <span className="unit">GHS ’000</span>
          </div>
          <div className="legend">
            <span>
              <i className="green" />
              Revenue
            </span>
            <span>
              <i className="lime" />
              Total expenses incl. production
            </span>
          </div>
          <div
            className="chart"
            role="img"
            aria-label={`Synthetic revenue ${money(data.revenue)}; total expenses including production ${money(data.revenue - data.net)} for ${data.label}`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={chart}
                margin={{ left: -25, right: 5, top: 8, bottom: 0 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="3 4"
                />
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "var(--muted)" }}
                  dy={10}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "var(--muted)" }}
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                  }}
                />
                <Area
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="expenses"
                  stroke="#A5D65D"
                  fill="#A5D65D"
                  fillOpacity={0.14}
                  strokeWidth={2}
                />
                <Area
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="revenue"
                  stroke="#357149"
                  fill="#357149"
                  fillOpacity={0.07}
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </article>
        <article className="panel balances">
          <div className="panel-heading">
            <div>
              <h2>Your money</h2>
              <p>Illustrative closing balances</p>
            </div>
            <Wallet size={19} />
          </div>
          <div className="cash">
            <span>Cash & bank balance</span>
            <strong>{money(data.cash)}</strong>
            <small>Cash · Bank · Mobile money</small>
          </div>
          <div className="balance-row">
            <span>
              <i className="balance-icon in">
                <ArrowDownLeft size={17} />
              </i>
              Receivables
            </span>
            <b>{money(data.receivables)}</b>
          </div>
          <div className="balance-row">
            <span>
              <i className="balance-icon out">
                <ArrowUpRight size={17} />
              </i>
              Payables
            </span>
            <b>{money(data.payables)}</b>
          </div>
          <p className="footnote">Sample balances, no bank connection</p>
        </article>
      </section>
      <section className="secondary-grid">
        <article className="panel">
          <div className="panel-heading">
            <div>
              <h2>Sales by flavour</h2>
              <p>Share of sample revenue</p>
            </div>
            <span className="unit">500 ml</span>
          </div>
          <div className="flavours">
            {[
              ["Original cane", 52, "#215831"],
              ["Ginger & lime", 31, "#78a74a"],
              ["Pineapple", 17, "#c4d89b"],
            ].map(([label, percent, color]) => (
              <div key={label}>
                <div>
                  <span>
                    <i style={{ background: color as string }} />
                    {label}
                  </span>
                  <b>{percent}%</b>
                </div>
                <div className="track">
                  <span
                    style={{
                      width: `${percent}%`,
                      background: color as string,
                    }}
                  />
                </div>
                <small>{money((data.revenue * Number(percent)) / 100)}</small>
              </div>
            ))}
          </div>
        </article>
        <article className="panel">
          <div className="panel-heading">
            <div>
              <h2>Production pulse</h2>
              <p>Factory performance · sample</p>
            </div>
            <Factory size={19} />
          </div>
          <div className="production">
            <div>
              <strong>{data.bottles.toLocaleString()}</strong>
              <span>Bottles produced</span>
            </div>
            <div>
              <strong>{data.yield}%</strong>
              <span>Production yield</span>
            </div>
          </div>
          <div className="yield-bar">
            <span style={{ width: `${data.yield}%` }} />
          </div>
          <div className="production-note">
            <span>Target yield</span>
            <b>95%</b>
          </div>
          <div className="batch-note">
            <span className="status-dot" />
            Illustrative output, not batch records
          </div>
        </article>
        <article className="panel">
          <div className="panel-heading">
            <div>
              <h2>Inventory attention</h2>
              <p>Sample stock alerts</p>
            </div>
            <span className="alert-count">2</span>
          </div>
          <div className="stock-row">
            <span className="stock-icon">
              <Boxes size={19} />
            </span>
            <div>
              <b>500 ml bottles</b>
              <small>Packaging material</small>
            </div>
            <span className="stock-qty">
              320 left<small>Below 500 minimum</small>
            </span>
          </div>
          <div className="stock-row">
            <span className="stock-icon">
              <Leaf size={19} />
            </span>
            <div>
              <b>Fresh sugarcane</b>
              <small>Raw material</small>
            </div>
            <span className="stock-qty">
              180 kg<small>Below 250 kg minimum</small>
            </span>
          </div>
          <NavLink className="text-link" to="/inventory">
            Inventory roadmap <ArrowRight size={15} />
          </NavLink>
        </article>
      </section>
      <section className="bottom-grid">
        <article className="panel transactions">
          <div className="panel-heading">
            <div>
              <h2>Recent transactions</h2>
              <p>Synthetic examples · {rows.length} shown</p>
            </div>
            <Button variant="outline" onClick={exportCSV}>
              <Download size={15} />
              Export CSV
            </Button>
          </div>
          <label className="search">
            <Search size={16} />
            <input
              aria-label="Search transactions"
              placeholder="Search transactions…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Transaction</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th className="amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <b>{t.name}</b>
                      <small>
                        {t.date} · {t.id}
                      </small>
                    </td>
                    <td>{t.method}</td>
                    <td>
                      <span
                        className={`badge ${t.status === "Outstanding" ? "pending" : ""}`}
                      >
                        {t.status}
                      </span>
                    </td>
                    <td className="amount">
                      <b>
                        {t.amount < 0 ? "−" : "+"}
                        {money(Math.abs(t.amount))}
                      </b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && (
              <p className="empty">No sample transactions match your search.</p>
            )}
          </div>
        </article>
        <article className="panel cashflow">
          <div className="panel-heading">
            <div>
              <h2>Cash flow</h2>
              <p>Sample cash movements · GHS ’000</p>
            </div>
          </div>
          <div
            className="mini-chart"
            role="img"
            aria-label="Illustrative cash inflows 28,000 and outflows 22,000 GHS; these are not a reconciled cash flow statement"
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={[
                  { name: "Week 1", in: 5, out: 4 },
                  { name: "Week 2", in: 7, out: 5 },
                  { name: "Week 3", in: 6, out: 5 },
                  { name: "Week 4", in: 10, out: 8 },
                ]}
              >
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 10, fill: "var(--muted)" }}
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                  }}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="in"
                  fill="#357149"
                  radius={[3, 3, 0, 0]}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="out"
                  fill="#A5D65D"
                  radius={[3, 3, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="legend">
            <span>
              <i className="green" />
              Money in
            </span>
            <span>
              <i className="lime" />
              Money out
            </span>
          </div>
          <p className="footnote">
            Illustration only; not a cash flow statement.
          </p>
        </article>
      </section>
    </>
  );
}

function Planned({ name, phase }: { name: string; phase: number }) {
  return (
    <section className="planned panel">
      <Logo className="planned-logo" />
      <p className="eyebrow">{phase ? `PLANNED · PHASE ${phase}` : "404"}</p>
      <h1>{name}</h1>
      <p>
        {phase
          ? "This module is part of the CaneFlow roadmap. It is not functional in this preview."
          : "This page does not exist."}
      </p>
      <p className="muted">
        Financial features will be introduced after accounting and permission
        controls are validated.
      </p>
      <Button asChild>
        <NavLink to="/">
          Back to overview <ArrowRight size={16} />
        </NavLink>
      </Button>
    </section>
  );
}

function Workspace({
  session,
  ready,
  onNotice,
}: {
  session: Session | null;
  ready: boolean;
  onNotice: (s: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: String(form.get("email")),
        password: String(form.get("password")),
      });
      if (error)
        setError("Sign-in failed. Check your credentials and try again.");
    } catch {
      setError("Unable to connect. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  if (!ready)
    return (
      <div className="panel planned" role="status">
        Checking sign-in…
      </div>
    );
  if (session)
    return (
      <section className="panel planned">
        <p className="eyebrow">AUTHENTICATED WORKSPACE</p>
        <h1>Welcome to CaneFlow</h1>
        <p>Signed in as {session.user.email}</p>
        <p>
          Business data is not connected. Company memberships, database
          permissions and accounting APIs must be configured and tested before
          business use.
        </p>
        <Button
          onClick={async () => {
            const { error } = await supabase!.auth.signOut();
            if (error) onNotice("Sign-out failed. Please retry.");
          }}
        >
          Sign out
        </Button>
      </section>
    );
  return (
    <section className="panel auth">
      <Logo className="auth-logo" />
      <p className="eyebrow">BUSINESS WORKSPACE</p>
      <h1>Welcome back</h1>
      <p>Sign in to your SoCane workspace.</p>
      {!supabase ? (
        <div className="setup-note">
          <b>Supabase setup required</b>
          <p>
            Sign-in is unavailable until the project URL and publishable key are
            configured. The public demo is available without an account.
          </p>
        </div>
      ) : (
        <form onSubmit={login}>
          <label>
            Email
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
          <small>
            Existing accounts only. Ask your administrator for access.
          </small>
        </form>
      )}
      <Button variant="outline" asChild>
        <NavLink to="/">
          Explore the demo <ArrowRight size={16} />
        </NavLink>
      </Button>
    </section>
  );
}
