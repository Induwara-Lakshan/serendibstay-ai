import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import "./ChatHistory.css";

export type CustomerSession = { username: string; access_token: string; recovery_configured?: boolean };
export type AccountLink = { action: "verify" | "reset"; token: string };
export class HistoryRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
type ChatSummary = { id: string; title: string; updated_at: string };
const api = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");
const storageKey = "customer_chat_session";

export function readCustomerSession(): CustomerSession | null {
  try { return JSON.parse(sessionStorage.getItem(storageKey) || "null"); }
  catch { return null; }
}

export function storeCustomerSession(session: CustomerSession | null) {
  if (session) sessionStorage.setItem(storageKey, JSON.stringify(session));
  else sessionStorage.removeItem(storageKey);
}

export async function historyRequest<T>(path: string, token?: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${api}/chat-history${path}`, { ...options, headers, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new HistoryRequestError(typeof data.detail === "string" ? data.detail : "Check your details and try again.", response.status);
  return data as T;
}

export default function ChatHistory<T extends { role: string; text: string }>({
  session, activeId, loadingChat, onSession, onOpen, onNew, onDelete, onClose, accountLink, onLinkComplete,
}: {
  session: CustomerSession | null;
  activeId: string | null;
  loadingChat: boolean;
  onSession: (session: CustomerSession | null) => void;
  onOpen: (id: string, messages: T[]) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
  accountLink: AccountLink | null;
  onLinkComplete: () => void;
}) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState(Boolean(session));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [forgot, setForgot] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [configured, setConfigured] = useState(Boolean(session?.recovery_configured));
  const token = session?.access_token;

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    historyRequest<ChatSummary[]>("/chats", token, { signal: controller.signal })
      .then(setChats)
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setListing(false); });
    return () => controller.abort();
  }, [token, loadingChat]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    historyRequest<{ recovery_configured: boolean }>("/account", token, { signal: controller.signal })
      .then((result) => setConfigured(result.recovery_configured)).catch(() => {});
    return () => controller.abort();
  }, [token, accountLink]);

  async function accountAction(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await historyRequest<{ message: string }>(path, token, {
        method: "POST", body: JSON.stringify({ ...values, ...(accountLink ? { token: accountLink.token } : {}) }),
      });
      if (accountLink?.action === "reset") onSession(null);
      if (accountLink) onLinkComplete();
      setRecovery(false);
      setForgot(false);
      setNotice(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete this request.");
    } finally {
      setBusy(false);
    }
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const next = await historyRequest<CustomerSession>(register ? "/register" : "/login", undefined, {
        method: "POST",
        body: JSON.stringify({ username: fields.get("username"), password: fields.get("password") }),
      });
      setListing(true);
      onSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  async function chatAction(id: string, remove: boolean) {
    if (remove && !window.confirm("Permanently delete this chat?")) return;
    setBusy(true);
    setError("");
    try {
      if (remove) {
        await historyRequest(`/chats/${id}`, token, { method: "DELETE" });
        setChats((rows) => rows.filter((row) => row.id !== id));
        onDelete(id);
      } else {
        const chat = await historyRequest<{ messages: T[] }>(`/chats/${id}`, token);
        onOpen(id, chat.messages);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to access this chat.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="chat-history-panel" aria-label="Chat history">
      <div className="chat-history-heading"><h2>Chat history</h2>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close history">×</button>
      </div>
      <button className="history-primary" type="button" onClick={onNew} disabled={busy || loadingChat}>＋ New chat</button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {accountLink ? (
        <form onSubmit={(event) => void accountAction(event, accountLink.action === "verify" ? "/verify-recovery-email" : "/reset-password")}>
          <h3>{accountLink.action === "verify" ? "Verify recovery email" : "Choose a new password"}</h3>
          {accountLink.action === "reset" && <label>New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72} required /></label>}
          <button className="history-primary" type="submit" disabled={busy}>{accountLink.action === "verify" ? "Verify email" : "Update password"}</button>
        </form>
      ) : session ? <>
        <div className="chat-history-account"><strong>{session.username}</strong>
          <button type="button" disabled={busy || loadingChat} onClick={() => {
            setChats([]); setError(""); onSession(null);
          }}>Sign out</button>
        </div>
        <button type="button" disabled={busy} onClick={() => setRecovery((open) => !open)}>
          {configured ? "Change recovery email" : "Add a recovery email"}
        </button>
        {recovery && <form onSubmit={(event) => void accountAction(event, "/recovery-email")}>
          <label>Recovery email<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
          <label>Current password<input name="password" type="password" autoComplete="current-password" minLength={12} maxLength={72} required /></label>
          <button className="history-primary" type="submit" disabled={busy}>Send verification link</button>
        </form>}
        {listing && <p role="status">Loading saved chats…</p>}
        {!listing && !chats.length && !error && <p>Your new conversations will appear here.</p>}
        <ul>{chats.map((chat) => (
          <li key={chat.id}>
            <button type="button" className="chat-history-title" aria-current={chat.id === activeId ? "true" : undefined}
              disabled={busy || loadingChat} onClick={() => void chatAction(chat.id, false)} title={chat.title}>{chat.title}</button>
            <button type="button" className="chat-history-delete" disabled={busy || loadingChat}
              onClick={() => void chatAction(chat.id, true)} aria-label={`Delete ${chat.title}`}>Delete</button>
          </li>
        ))}</ul>
      </> : forgot ? (
        <form onSubmit={(event) => void accountAction(event, "/forgot-password")}>
          <label>Username<input name="username" autoComplete="username" required /></label>
          <button className="history-primary" type="submit" disabled={busy}>Send reset link</button>
          <button type="button" disabled={busy} onClick={() => { setForgot(false); setError(""); }}>Back to sign in</button>
        </form>
      ) : <>
        <p>Sign in to chat and automatically save conversations to your private account.</p>
        <form onSubmit={(event) => void authenticate(event)}>
          <label>Username<input name="username" autoComplete="username" pattern="[A-Za-z0-9._\-]{3,32}"
            title="3–32 letters, numbers, dots, underscores or hyphens" required /></label>
          <label>Password<input name="password" type="password" autoComplete={register ? "new-password" : "current-password"}
            minLength={12} maxLength={72} required /></label>
          <button className="history-primary" type="submit" disabled={busy || loadingChat}>{register ? "Create account" : "Sign in"}</button>
        </form>
        <button type="button" disabled={busy || loadingChat} onClick={() => { setRegister(!register); setError(""); }}>
          {register ? "I already have an account" : "Create a customer account"}
        </button>
        {!register && <button type="button" disabled={busy} onClick={() => { setForgot(true); setError(""); }}>Forgot password?</button>}
      </>}
    </aside>
  );
}
