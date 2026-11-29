import { useEffect, useState } from "react";
import type { FormEvent } from "react";

const bookingsUrl = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "") + "/bookings";

type Booking = {
  id: number;
  hotel_name: string;
  check_in: string;
  check_out: string;
  status: string;
  total_lkr: string | null;
  room_name: string | null;
  air_conditioned: boolean | null;
  room_beds: string | null;
  room_quantity: number | null;
  adults: number | null;
  children: number | null;
  quoted_total_lkr: string | null;
  hold_expires_at: string | null;
  payment_token: string | null;
  recipient_hint?: string;
  test_recipient?: boolean;
  email_status?: "sent" | "sent_local_link" | "failed" | "unavailable" | "test_recipient";
};

const emailMessages = {
  sent: "Mail server accepted the payment email.",
  sent_local_link: "Mail server accepted the payment email. Its localhost link opens on this computer.",
  failed: "The payment email could not be sent. Retry or copy the payment link.",
  unavailable: "Payment email is unavailable. Check the configured frontend URL.",
  test_recipient: "Email skipped because this booking uses a test address.",
};

const bookingStatuses: Record<string, string> = {
  pending: "Needs approval", approved: "Awaiting payment", payment_pending: "Payment in progress",
  paid: "Paid", rejected: "Declined", expired: "Hold expired",
};
const money = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function staffHeaders() {
  return { Authorization: `Bearer ${sessionStorage.getItem("hotel_staff_access_token") ?? ""}` };
}

export default function HotelBookingRequests() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState("");
  const [working, setWorking] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [copied, setCopied] = useState<number | null>(null);
  const [filter, setFilter] = useState("all");
  const pendingCount = bookings.filter((booking) => booking.status === "pending").length;
  const awaitingPayment = bookings.filter((booking) => ["approved", "payment_pending"].includes(booking.status)).length;
  const visibleBookings = bookings.filter((booking) =>
    filter === "all" || (filter === "approved" ? ["approved", "payment_pending"].includes(booking.status) : booking.status === filter)
  );

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${bookingsUrl}/hotel`, { headers: staffHeaders(), signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load bookings. Check your hotel session.");
        setBookings(await response.json());
      })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);

  async function approve(event: FormEvent<HTMLFormElement>, booking: Booking) {
    event.preventDefault();
    if (working !== null) return;
    const total = String(new FormData(event.currentTarget).get("total_lkr") ?? "");
    setWorking(booking.id);
    setError("");
    try {
      const response = await fetch(`${bookingsUrl}/${booking.id}/approve`, {
        method: "POST",
        headers: { ...staffHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ total_lkr: total }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Unable to approve booking.");
      setBookings((rows) => rows.map((row) => row.id === booking.id
        ? { ...row, status: data.status, total_lkr: total, payment_token: data.payment_token, email_status: data.email_status,
            hold_expires_at: data.hold_expires_at } : row));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to approve booking.");
    } finally {
      setWorking(null);
    }
  }

  async function rejectBooking(booking: Booking) {
    if (working !== null || !window.confirm(`Reject booking #${booking.id}?`)) return;
    setWorking(booking.id);
    setError("");
    try {
      const response = await fetch(`${bookingsUrl}/${booking.id}/reject`, {
        method: "POST", headers: staffHeaders(),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Unable to reject booking.");
      setBookings((rows) => rows.map((row) => row.id === booking.id ? { ...row, status: data.status } : row));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reject booking.");
    } finally {
      setWorking(null);
    }
  }

  async function resendPaymentEmail(booking: Booking) {
    if (working !== null) return;
    setWorking(booking.id);
    setError("");
    try {
      const response = await fetch(`${bookingsUrl}/${booking.id}/resend-payment-email`, {
        method: "POST",
        headers: staffHeaders(),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Unable to resend payment email.");
      setBookings((rows) => rows.map((row) => row.id === booking.id
        ? { ...row, payment_token: data.payment_token, email_status: data.email_status } : row));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resend payment email.");
    } finally {
      setWorking(null);
    }
  }

  async function copyPaymentLink(booking: Booking) {
    const url = new URL(window.location.pathname, window.location.origin);
    url.hash = new URLSearchParams({ booking_payment: booking.payment_token ?? "" }).toString();
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(booking.id);
    } catch {
      setError("Unable to copy the payment link.");
    }
  }

  return (
    <section className="hotel-bookings" aria-labelledby="hotel-bookings-title">
      <div className="hotel-section-heading">
        <h2 id="hotel-bookings-title">Booking Requests</h2>
        <button className="hotel-action" type="button" disabled={loading || working !== null} onClick={() => {
        setLoading(true);
        setError("");
        setRefresh((value) => value + 1);
        }}>Refresh bookings</button>
      </div>
      {!loading && <div className="hotel-booking-summary">
        <div><span>Needs approval</span><strong>{pendingCount}</strong></div>
        <div><span>Awaiting payment</span><strong>{awaitingPayment}</strong></div>
        <div><span>Total bookings</span><strong>{bookings.length}</strong></div>
      </div>}
      {bookings.length > 0 && <label className="hotel-booking-filter">Status
        <select value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All bookings</option>
          <option value="pending">Needs approval</option>
          <option value="approved">Awaiting payment</option>
          <option value="paid">Paid</option>
          <option value="rejected">Declined</option>
          <option value="expired">Hold expired</option>
        </select>
      </label>}
      {loading && <p role="status">Loading bookings…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !visibleBookings.length && <p className="hotel-booking-card">{bookings.length ? "No bookings match this status." : "No booking requests yet."}</p>}
      {visibleBookings.map((booking) => (
        <article key={booking.id} className="hotel-booking-card">
          <div className="hotel-section-heading">
            <h3>Booking #{booking.id}</h3>
            <span className="hotel-booking-status" data-status={booking.status}>{bookingStatuses[booking.status] ?? booking.status}</span>
          </div>
          <dl className="hotel-booking-details">
            <div><dt>Check-in</dt><dd>{booking.check_in ? shortDate.format(new Date(booking.check_in)) : "—"}</dd></div>
            <div><dt>Check-out</dt><dd>{booking.check_out ? shortDate.format(new Date(booking.check_out)) : "—"}</dd></div>
            <div><dt>Total</dt><dd>{booking.total_lkr || booking.quoted_total_lkr ? money.format(Number(booking.total_lkr ?? booking.quoted_total_lkr)) : "—"}</dd></div>
            {booking.recipient_hint && <div><dt>Payment email</dt><dd>{booking.recipient_hint}</dd></div>}
          </dl>
          {booking.test_recipient && !booking.email_status && <p>This booking uses a test address. Use the payment link to test checkout.</p>}
          {booking.room_name && <p>{booking.room_quantity} × {booking.room_name} · {booking.air_conditioned ? "AC" : "Non-AC"} · {booking.room_beds} · {booking.adults} adults, {booking.children} children</p>}
          {booking.status === "approved" && booking.hold_expires_at && <p>Payment deadline {new Date(booking.hold_expires_at).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })}</p>}
          {booking.status === "pending" && (
            <form className="hotel-booking-actions" onSubmit={(event) => void approve(event, booking)}>
              <label>Total for the stay (LKR) <input name="total_lkr" type="number" min="0.01" max="9999999999.99" step="0.01"
                defaultValue={booking.quoted_total_lkr ?? ""} readOnly={booking.quoted_total_lkr !== null}
                placeholder="Enter the full stay total" required /></label>
              <button className="hotel-action hotel-action-primary" type="submit" disabled={working !== null}>Approve booking</button>
              <button className="hotel-action hotel-action-danger" type="button" disabled={working !== null} onClick={() => void rejectBooking(booking)}>Reject booking</button>
            </form>
          )}
          {booking.email_status && <p role="status">{emailMessages[booking.email_status]}</p>}
          {booking.payment_token && (
            <div className="hotel-booking-actions">
              <button className="hotel-action" type="button" onClick={() => void copyPaymentLink(booking)}>
                {copied === booking.id ? "Payment link copied" : "Copy customer payment link"}
              </button>{" "}
              {!booking.test_recipient && <button className="hotel-action hotel-action-primary" type="button" disabled={working !== null} onClick={() => void resendPaymentEmail(booking)}>
                {working === booking.id ? "Sending payment email…" : "Send payment email"}
              </button>}
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
