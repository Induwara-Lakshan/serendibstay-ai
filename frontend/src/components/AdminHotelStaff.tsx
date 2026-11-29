import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { hotelStaffRequest } from "./HotelPortal";
import "./AdminRoomReview.css";
import "./AdminHotelStaff.css";

type Hotel = { id: number; name: string; district: string };
type Staff = { id: number; email: string; hotel_name: string; active: boolean };

function adminHeaders() {
  return { Authorization: `Bearer ${sessionStorage.getItem("admin_access_token") ?? ""}` };
}

export default function AdminHotelStaff() {
  const [hotels, setHotels] = useState<Hotel[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const options = { headers: adminHeaders(), signal: controller.signal };
    Promise.all([hotelStaffRequest("/hotels/admin/list", options), hotelStaffRequest("/hotel-staff/admin", options)])
      .then(([hotelRows, staffRows]) => {
        setHotels(hotelRows);
        setStaff(staffRows);
      })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  async function createInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const hotelId = Number(fields.get("hotel_id"));
    setError("");
    setMessage("");
    setInviteLink("");
    setBusy(true);
    try {
      const data = await hotelStaffRequest("/hotel-staff/admin/invites", {
        method: "POST",
        headers: { ...adminHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ hotel_id: hotelId, email: fields.get("email") }),
      });
      const link = new URL(window.location.pathname, window.location.origin);
      link.hash = new URLSearchParams({ hotel_invite: data.invite_token }).toString();
      setInviteLink(link.href);
      form.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create the invitation.");
    } finally {
      setBusy(false);
    }
  }

  async function disableAccount(account: Staff) {
    if (!window.confirm(`Disable access for ${account.email}?`)) return;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await hotelStaffRequest(`/hotel-staff/admin/${account.id}/disable`, { method: "PATCH", headers: adminHeaders() });
      setStaff((rows) => rows.map((row) => row.id === account.id ? { ...row, active: false } : row));
      setMessage("Hotel staff account disabled.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to disable the account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-room-review admin-staff" aria-labelledby="admin-staff-title">
      <header className="room-review-heading"><h2 id="admin-staff-title">Hotel Staff Accounts</h2></header>
      {message && <p className="room-review-feedback" role="status">{message}</p>}
      {error && <p className="room-review-feedback" role="alert">{error}</p>}
      <div className="admin-staff-layout">
      <section className="room-review-card">
      <h3>Invite hotel staff</h3>
      <form className="room-review-form admin-staff-form" onSubmit={(event) => void createInvite(event)}>
        <label>Hotel <select name="hotel_id" defaultValue="" required disabled={loading || busy}>
          <option value="" disabled>Select a hotel</option>
          {hotels.map((hotel) => <option key={hotel.id} value={hotel.id}>{hotel.name} ({hotel.district}, #{hotel.id})</option>)}
        </select></label>
        <label>Staff email <input name="email" type="email" placeholder="name@hotel.com" required disabled={loading || busy} /></label>
        <button type="submit" disabled={busy || loading || !hotels.length}>{busy ? "Please wait…" : "Create invitation"}</button>
      </form>
      {inviteLink && (
        <div className="admin-staff-invite">
          <h4>Invitation ready</h4>
          <p>Share this one-time link with the verified staff member. It expires in 24 hours.</p>
          {["localhost", "127.0.0.1"].includes(window.location.hostname) && <p>This local link opens only on this computer.</p>}
          <label>Invitation link <input value={inviteLink} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
          <button type="button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(inviteLink);
              setMessage("Invitation link copied.");
            } catch {
              setError("Select the invitation link to copy it manually.");
            }
          }}>Copy invitation link</button>
        </div>
      )}
      </section>
      <section className="room-review-card">
      <div className="room-review-heading"><h3>Existing accounts</h3>
        {!loading && (!error || staff.length > 0) && <span>{staff.filter((account) => account.active).length} active</span>}</div>
      {loading && <p role="status">Loading staff accounts…</p>}
      {!loading && !error && staff.length === 0 && <p>Staff accounts appear here after the invitation is activated.</p>}
      <ul className="admin-staff-accounts">{staff.map((account) => (
        <li key={account.id}>
          <div><strong>{account.hotel_name}</strong><span className="admin-staff-email">{account.email}</span></div>
          <div className="admin-staff-actions">
            <span className="room-review-status" data-status={account.active ? "approved" : "paused"}>{account.active ? "Active" : "Disabled"}</span>
            {account.active && <button className="admin-staff-disable" type="button" disabled={busy}
              aria-label={`Disable access for ${account.email}`} onClick={() => void disableAccount(account)}>Disable access</button>}
          </div>
        </li>
      ))}</ul>
      </section>
      </div>
    </section>
  );
}
