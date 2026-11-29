import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import HotelBookingRequests from "./HotelBookingRequests";
import HotelRoomManagement from "./HotelRoomManagement";
import "./HotelPortal.css";

const api = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");
const sessionKey = "hotel_staff_access_token";

export function clearHotelStaffSession() {
  sessionStorage.removeItem(sessionKey);
}

export async function hotelStaffRequest(path: string, init?: RequestInit) {
  const response = await fetch(`${api}${path}`, init);
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Unable to complete the request.");
  return data;
}

export default function HotelPortal({ onBack }: { onBack: () => void }) {
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("hotel_invite") || "");
  const [token, setToken] = useState(() => sessionStorage.getItem(sessionKey) || "");
  const [hotelName, setHotelName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"bookings" | "rooms">("bookings");

  useEffect(() => {
    if (!token || invite) return;
    const controller = new AbortController();
    hotelStaffRequest("/hotel-staff/me", {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    }).then((data) => setHotelName(data.hotel_name)).catch((err: Error) => {
      if (controller.signal.aborted) return;
      clearHotelStaffSession();
      setToken("");
      setError(err.message);
    });
    return () => controller.abort();
  }, [token, invite]);

  function clearInvite() {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setInvite("");
  }

  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = fields.get("password");
    if (password !== fields.get("confirmation")) {
      setError("The passwords must match.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await hotelStaffRequest("/hotel-staff/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: invite, password }),
      });
      clearHotelStaffSession();
      setToken("");
      setHotelName("");
      clearInvite();
      setNotice("Account activated. Sign in with your staff email and new password.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to activate the account.");
    } finally {
      setBusy(false);
    }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      const data = await hotelStaffRequest("/hotel-staff/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: fields.get("email"), password: fields.get("password") }),
      });
      sessionStorage.setItem(sessionKey, data.access_token);
      setToken(data.access_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  if (hotelName && !invite) return (
    <div className="hotel-workspace">
      <header className="hotel-workspace-bar">
        <div className="hotel-workspace-width">
          <button className="hotel-action hotel-action-quiet" type="button" onClick={onBack}>← Back to chat</button>
          <button className="hotel-action hotel-action-quiet" type="button" onClick={() => {
            clearHotelStaffSession();
            setHotelName("");
            setToken("");
            setTab("bookings");
          }}>Sign out</button>
        </div>
      </header>
      <main className="hotel-workspace-width">
        <div className="hotel-workspace-heading">
          <p>Hotel Portal</p>
          <h1>{hotelName}</h1>
        </div>
        <nav className="hotel-workspace-nav" aria-label="Hotel Portal">
          <button type="button" aria-pressed={tab === "bookings"} onClick={() => setTab("bookings")}>Booking Requests</button>
          <button type="button" aria-pressed={tab === "rooms"} onClick={() => setTab("rooms")}>Manage Rooms</button>
        </nav>
        {tab === "rooms" ? <HotelRoomManagement token={token} /> : <HotelBookingRequests />}
      </main>
    </div>
  );

  return (
    <div className="provider-login-page">
      <main className="provider-login-card hotel-login-card">
        <button type="button" className="provider-login-back" onClick={() => {
          if (invite) clearInvite();
          onBack();
        }}>Back to chat</button>
        {invite ? (
          <>
            <h1>Activate Hotel Account</h1>
            <form className="provider-login-form" onSubmit={(event) => void activate(event)}>
              <label className="provider-login-field">New password
                <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />
              </label>
              <label className="provider-login-field">Confirm password
                <input name="confirmation" type="password" autoComplete="new-password" required />
              </label>
              {error && <p role="alert">{error}</p>}
              <button type="submit" className="provider-login-button" disabled={busy}>Activate account</button>
            </form>
          </>
        ) : token ? <p role="status">Loading your hotel portal…</p> : (
          <>
            <h1>Hotel Login</h1>
            {notice && <p role="status">{notice}</p>}
            <form className="provider-login-form" onSubmit={(event) => void signIn(event)}>
              <label className="provider-login-field">Staff email
                <input name="email" type="email" autoComplete="username" required />
              </label>
              <label className="provider-login-field">Password
                <input name="password" type="password" autoComplete="current-password" required />
              </label>
              {error && <p role="alert">{error}</p>}
              <button className="provider-login-button" disabled={busy} type="submit">Sign in</button>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
