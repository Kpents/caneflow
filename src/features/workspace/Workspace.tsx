import { useEffect, useMemo, useState, type FormEvent } from "react";
import { NavLink, useSearchParams } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import {
  ArrowRight,
  LogOut,
  RefreshCw,
  LockKeyhole,
  Building2,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { Logo } from "../../components/Logo";
import { Button } from "../../components/ui/button";
import Accounting from "../accounting/Accounting";
import Sales from "../sales/Sales";
import { connectSales } from "../sales/api";
import Operations from "../operations/Operations";
import Business from "../operations/Business";
import { connectOperations } from "../operations/api";
import {
  connectAccounting,
  loadCompanies,
  type CompanyAccess,
} from "../accounting/api";

export default function Workspace({
  session,
  ready,
  onNotice,
}: {
  session: Session | null;
  ready: boolean;
  onNotice: (value: string) => void;
}) {
  if (!ready)
    return (
      <div className="panel planned" role="status">
        Checking sign-in…
      </div>
    );
  if (session && supabase)
    return <CompanyWorkspace key={session.user.id} session={session} />;
  return <SignIn onNotice={onNotice} />;
}
function SignIn({ onNotice }: { onNotice: (value: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [method, setMethod] = useState<"password" | "email">("email");
  const [sent, setSent] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const email = String(form.get("email")).trim();
      const result =
        method === "email"
          ? await supabase.auth.signInWithOtp({
              email,
              options: {
                shouldCreateUser: false,
                emailRedirectTo: `${location.origin}${import.meta.env.BASE_URL}#/workspace`,
              },
            })
          : await supabase.auth.signInWithPassword({
              email,
              password: String(form.get("password")),
            });
      if (result.error) throw result.error;
      if (method === "email") {
        setSent(true);
        onNotice(
          "If this address has access, a sign-in link will arrive shortly. Use the same browser to open it.",
        );
      }
    } catch {
      setError(
        method === "email"
          ? "Unable to request a sign-in link. Check your address or try again shortly."
          : "Sign-in failed. Check your credentials and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel auth">
      <Logo className="auth-logo" />
      <p className="eyebrow">SOCANE DEVELOPMENT WORKSPACE</p>
      <h1>Welcome back</h1>
      <p>Sign in to your permission-controlled workspace.</p>
      {!supabase ? (
        <div className="setup-note">
          <b>Supabase setup required</b>
          <p>
            Sign-in is unavailable until the project URL and publishable key are
            configured. The public demo is available without an account.
          </p>
        </div>
      ) : (
        <>
          <div className="signin-methods">
            <Button
              variant={method === "email" ? "default" : "outline"}
              onClick={() => {
                setMethod("email");
                setError("");
                setSent(false);
              }}
            >
              Email link
            </Button>
            <Button
              variant={method === "password" ? "default" : "outline"}
              onClick={() => {
                setMethod("password");
                setError("");
                setSent(false);
              }}
            >
              Password
            </Button>
          </div>
          <form onSubmit={submit}>
            <label>
              Email
              <input
                name="email"
                type="email"
                autoComplete="username"
                required
              />
            </label>
            {method === "password" && (
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            {sent && (
              <p role="status">Check your email for the sign-in link.</p>
            )}
            <Button type="submit" disabled={busy}>
              {busy
                ? "Please wait…"
                : method === "email"
                  ? "Send sign-in link"
                  : "Sign in"}
            </Button>
            <small>
              Invited accounts only. Signing in does not grant company access.
            </small>
          </form>
        </>
      )}
      <Button variant="outline" asChild>
        <NavLink to="/">
          Explore the public demo <ArrowRight size={16} />
        </NavLink>
      </Button>
    </section>
  );
}
function CompanyWorkspace({ session }: { session: Session }) {
  const [params, setParams] = useSearchParams();
  const requestedView = params.get("view");
  const [companies, setCompanies] = useState<CompanyAccess[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    loadCompanies(supabase!)
      .then((rows) => {
        if (active) {
          setCompanies(rows);
          setSelected(rows[0]?.id ?? "");
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setError("Could not load your company access. Please retry.");
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [session.user.id]);
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const rows = await loadCompanies(supabase!);
      setCompanies(rows);
      setSelected((id) =>
        rows.some((c) => c.id === id) ? id : (rows[0]?.id ?? ""),
      );
    } catch {
      setCompanies([]);
      setSelected("");
      setError("Could not refresh company access. Please retry.");
    } finally {
      setLoading(false);
    }
  }
  const company = companies.find((c) => c.id === selected);
  const view =
    requestedView ??
    (company?.role === "sales"
      ? "sales"
      : company?.role === "production"
        ? "production"
        : company?.role === "inventory"
          ? "inventory"
          : "overview");
  const salesView = view === "sales";
  const connection = useMemo(
    () => (company ? connectAccounting(supabase!, company) : undefined),
    [company],
  );
  const salesConnection = useMemo(
    () => (company ? connectSales(supabase!, company.id) : undefined),
    [company],
  );
  const operationsConnection = useMemo(
    () => (company ? connectOperations(supabase!, company.id) : undefined),
    [company],
  );
  const finance =
    !!company && ["administrator", "accountant"].includes(company.role);
  return (
    <>
      <div className="workspace-bar">
        <div>
          <Building2 size={18} />
          <span>
            Signed in as <b>{session.user.email}</b>
          </span>
        </div>
        <div>
          <Button variant="outline" onClick={refresh} disabled={loading}>
            <RefreshCw size={14} />
            Refresh access
          </Button>
          <Button
            variant="ghost"
            onClick={async () => {
              const { error } = await supabase!.auth.signOut();
              if (error) setError("Sign-out failed. Please retry.");
            }}
          >
            <LogOut size={14} />
            Sign out
          </Button>
        </div>
      </div>
      {error && (
        <p className="notice form-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <section className="panel planned" role="status">
          Loading company access…
        </section>
      ) : !companies.length ? (
        <section className="panel planned">
          <LockKeyhole size={28} />
          <h1>Company access pending</h1>
          <p>
            Your account is signed in, but it has no assigned company
            membership. Ask the workspace administrator to grant access. No
            business records are available.
          </p>
          <Button variant="outline" onClick={refresh}>
            Check access again
          </Button>
        </section>
      ) : (
        <>
          <label className="company-select">
            Company
            <select
              aria-label="Company"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              {companies.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name} · {c.role}
                </option>
              ))}
            </select>
          </label>
          <div className="sales-nav" aria-label="Workspace modules">
            {(finance
              ? [
                  "overview",
                  "accounting",
                  "sales",
                  "purchases",
                  "inventory",
                  "production",
                  "reports",
                  ...(company?.role === "administrator" ? ["setup"] : []),
                ]
              : company?.role === "sales"
                ? ["sales"]
                : company?.role === "production"
                  ? ["inventory", "production"]
                  : company?.role === "inventory"
                    ? ["inventory"]
                    : []
            ).map((v) => (
              <Button
                key={v}
                variant={view === v ? "default" : "outline"}
                onClick={() => setParams({ view: v })}
              >
                {v === "overview"
                  ? "Live overview"
                  : v === "production"
                    ? "Production workspace"
                    : v === "setup"
                      ? "Operational setup"
                      : v[0].toUpperCase() + v.slice(1) + " workspace"}
              </Button>
            ))}
          </div>
          {company &&
          operationsConnection &&
          finance &&
          ["overview", "reports"].includes(view) ? (
            <Business
              key={company.id + "-" + company.role + "-" + view}
              connection={operationsConnection}
              name={company.name}
              view={view as "overview" | "reports"}
            />
          ) : company &&
            operationsConnection &&
            ["purchases", "inventory", "production", "setup"].includes(view) &&
            (finance ||
              (view === "inventory" &&
                ["inventory", "production"].includes(company.role)) ||
              (view === "production" && company.role === "production")) ? (
            <Operations
              key={company.id + "-" + company.role + "-" + view}
              company={company}
              connection={operationsConnection}
              view={view as "purchases" | "inventory" | "production" | "setup"}
            />
          ) : salesView &&
            company &&
            salesConnection &&
            ["administrator", "accountant", "sales"].includes(company.role) ? (
            <Sales
              key={`${company.id}-${company.role}`}
              company={company}
              connection={salesConnection}
            />
          ) : view === "accounting" &&
            company &&
            ["administrator", "accountant"].includes(company.role) ? (
            <Accounting
              key={`${company.id}-${company.role}`}
              connection={connection}
            />
          ) : (
            <section className="panel planned">
              <LockKeyhole size={28} />
              <h1>
                {view === "overview"
                  ? "Workspace"
                  : view[0].toUpperCase() + view.slice(1)}{" "}
                access restricted
              </h1>
              <p>
                Your {company?.role} role does not have permission to view or
                post {salesView ? "sales" : "accounting"} records. These
                permissions are enforced by the database.
              </p>
            </section>
          )}
        </>
      )}
    </>
  );
}
