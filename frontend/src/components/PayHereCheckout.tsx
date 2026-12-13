import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import "./PayHereCheckout.css";

const api = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "") + "/payments/payhere";
const sandboxUrl = "https://sandbox.payhere.lk/pay/checkout";
const paymentFields = [
  "merchant_id", "return_url", "cancel_url", "notify_url", "order_id",
  "items", "currency", "amount", "first_name", "last_name", "email",
  "phone", "address", "city", "country", "hash",
] as const;

type DemoHotel = { hotel_id: number; hotel_name: string; price_per_night: string };
type Checkout = Record<(typeof paymentFields)[number], string> & { checkout_url: string };
type BookingPayment = {
  hold_expires_at: string | null;
  id: number;
  hotel_name: string;
  check_in: string;
  check_out: string;
  status: string;
  payment_status: string | null;
  total_lkr: string | null;
  payable: boolean;
  resumable: boolean;
};

function nextDate(value: string) {
  const next = new Date(Date.parse(value) + 86_400_000);
  return Number.isFinite(next.getTime()) ? next.toISOString().split("T")[0] : "";
}

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.detail;
    throw new Error(typeof detail === "string"
      ? detail
      : detail?.[0]?.msg || "The payment service could not complete the request.");
  }
  return data as T;
}

export function PayHereReturn() {
  const params = new URLSearchParams(window.location.search);
  const order = params.get("payhere_order");
  const cancelled = params.get("payhere_return") === "cancel";
  const [message, setMessage] = useState("Checking payment status…");
  const [refresh, setRefresh] = useState(0);
  const [canRefresh, setCanRefresh] = useState(false);

  useEffect(() => {
    if (!order) return;

    const statusUrl = `${api}/status/${encodeURIComponent(order)}`;
    const controller = new AbortController();
    let timer: number | undefined;
    let checks = 0;

    async function checkStatus() {
      try {
        const response = await fetch(statusUrl, {
          signal: controller.signal,
          cache: "no-store",
        });
        const { status, is_demo } = await readResponse<{ status: string; is_demo: boolean }>(response);
        if (controller.signal.aborted) return;

        if (status === "success") {
          setMessage(is_demo ? "Sandbox payment verified. Your demo booking is confirmed."
            : "Sandbox payment verified. Your booking is marked Paid.");
        } else if (status === "failed" || status === "cancelled") {
          setMessage(is_demo ? `Sandbox payment ${status}. Your demo booking was cancelled.`
            : `Sandbox payment ${status}. No payment was recorded for your booking.`);
        } else if (!cancelled && ++checks < 6) {
          setMessage("Waiting for PayHere to verify your sandbox payment…");
          timer = window.setTimeout(checkStatus, 2000);
        } else {
          setMessage(cancelled
            ? "You left sandbox checkout. Payment verification is still pending."
            : "Sandbox payment verification is still pending.");
          setCanRefresh(true);
        }
      } catch {
        if (!controller.signal.aborted) {
          setMessage("Payment status is temporarily unavailable.");
          setCanRefresh(true);
        }
      }
    }

    void checkStatus();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [order, cancelled, refresh]);

  if (!order) return null;

  return (
    <div className="payhere-panel">
      <p role="status">{message}</p>
      {canRefresh && (
        <button type="button" onClick={() => {
          setCanRefresh(false);
          setMessage("Checking payment status…");
          setRefresh((attempt) => attempt + 1);
        }}>
          Check status
        </button>
      )}
    </div>
  );
}

export function BookingPaymentCard({ token, openCheckoutByDefault = false }: {
  token: string;
  openCheckoutByDefault?: boolean;
}) {
  const [booking, setBooking] = useState<BookingPayment | null>(null);
  const [error, setError] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(openCheckoutByDefault);
  const [checkoutPrepared, setCheckoutPrepared] = useState(false);
  const [resume, setResume] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [checking, setChecking] = useState(true);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const checkStatus = async () => {
      try {
        const response = await fetch(`${api}/booking-status`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          signal: controller.signal,
        });
        const result = await readResponse<BookingPayment>(response);
        if (controller.signal.aborted) return;
        setBooking(result);
        setLastChecked(new Date());
        setError("");
        if (result.status === "pending" || result.payment_status === "pending") {
          timer = window.setTimeout(checkStatus, 5000);
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to check booking.");
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    };
    void checkStatus();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [token, refresh]);

  const showCheckout = checkoutOpen && !error && (
    booking?.payable || (booking?.resumable && resume) || (checkoutPrepared && booking?.payment_status === "pending")
  );

  return (
    <section className="payhere-panel" aria-label="Booking payment">
      {error && <p role="alert">{error}</p>}
      {!booking && !error && <p role="status">Checking booking status…</p>}
      {booking && (
        <>
          <strong>Booking #{booking.id} · {booking.hotel_name}</strong>
          <p>{booking.check_in} – {booking.check_out}</p>
          <p className="travel-status" data-status={booking.status} role="status">{booking.status === "paid" ? "Paid (sandbox)"
            : booking.payment_status === "pending" ? "Awaiting PayHere verification"
            : booking.status === "approved" ? (booking.payable ? "Ready to pay" : "Approved")
            : booking.status === "rejected" ? "Declined by the hotel"
            : booking.status === "expired" ? "Payment hold expired. Request a room again."
            : booking.status === "cancelled" ? "Booking cancelled" : "Awaiting hotel approval"}</p>
          {booking.payment_status === "pending" && !checkoutPrepared && (
            <p>Awaiting a payment result. If PayHere closed before you entered card details, reopen the existing Sandbox checkout below.</p>
          )}
          {booking.resumable && !showCheckout && !error && <button type="button" onClick={() => {
            setResume(true);
            setCheckoutOpen(true);
          }}>Reopen PayHere Sandbox</button>}
          {booking.status === "approved" && booking.payment_status !== "pending" && booking.hold_expires_at && (
            <p>Pay before {new Date(booking.hold_expires_at).toLocaleString("en-LK", { timeZone: "Asia/Colombo" })} Sri Lanka time.</p>
          )}
          {booking.total_lkr && <p>Total LKR {Number(booking.total_lkr).toFixed(2)}</p>}
          {!window.location.hash.includes("booking_payment=") && (
            <p><a target="_blank" rel="noopener noreferrer"
              href={`#${new URLSearchParams({ booking_payment: token })}`}>Open booking status in a new tab</a></p>
          )}
          {booking.payable && !error && !checkoutOpen && (
            <button type="button" onClick={() => setCheckoutOpen(true)}>Pay for this booking</button>
          )}
        </>
      )}
      {!showCheckout && (
        <>
          <button type="button" disabled={checking} onClick={() => {
            setChecking(true);
            setError("");
            setRefresh((value) => value + 1);
          }}>{checking ? "Checking status…" : "Refresh status"}</button>
          <p role="status">
            {checking ? "Checking the booking status."
              : lastChecked && !error && `Last checked at ${lastChecked.toLocaleTimeString("en-LK", {
                timeZone: "Asia/Colombo", hour: "numeric", minute: "2-digit", second: "2-digit",
              })}.${booking?.payment_status === "pending" ? " PayHere confirmation has not arrived yet." : ""}`}
          </p>
        </>
      )}
      {showCheckout && booking && (
        <PayHereCheckout booking={{ ...booking, token }} resume={resume} onPrepared={() => setCheckoutPrepared(true)} onClose={() => {
          setCheckoutPrepared(false);
          setResume(false);
          setCheckoutOpen(false);
          setRefresh((value) => value + 1);
        }} />
      )}
    </section>
  );
}

export default function PayHereCheckout({ onClose, booking, onPrepared, resume = false }: {
  onClose: () => void;
  booking?: BookingPayment & { token: string };
  onPrepared?: () => void;
  resume?: boolean;
}) {
  const [hotel, setHotel] = useState<DemoHotel | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [billing, setBilling] = useState<Record<string, string> | null>(null);
  const [prepared, setPrepared] = useState<Checkout | null>(null);
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const submitting = useRef(false);
  const gatewayForm = useRef<HTMLFormElement>(null);
  const gatewaySubmitted = useRef(false);
  const today = new Date().toLocaleDateString("en-CA");
  const earliestCheckOut = nextDate(checkIn || today);
  const nights = (Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000;

  useEffect(() => {
    function restoreCheckout(event: PageTransitionEvent) {
      if (event.persisted) {
        submitting.current = false;
        setBusy(false);
      }
    }

    window.addEventListener("pageshow", restoreCheckout);
    return () => window.removeEventListener("pageshow", restoreCheckout);
  }, []);

  useEffect(() => {
    if (booking) return;
    const controller = new AbortController();
    fetch(`${api}/demo`, { signal: controller.signal })
      .then(readResponse<DemoHotel>)
      .then(setHotel)
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [booking]);

  useEffect(() => {
    if (prepared && gatewayForm.current && !gatewaySubmitted.current) {
      gatewaySubmitted.current = true;
      gatewayForm.current.requestSubmit();
    }
  }, [prepared]);

  function reviewBilling(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!hotel && !booking) || submitting.current || prepared) return;
    if (!booking && !(nights > 0)) {
      setError("Check-out must be after check-in.");
      return;
    }

    setBilling(Object.fromEntries(
      Array.from(new FormData(event.currentTarget), ([name, value]) => [name, String(value).trim()]),
    ));
    setError("");
  }

  async function openGateway() {
    if (!billing || submitting.current || prepared) return;
    submitting.current = true;
    setBusy(true);
    setError("");

    try {
      const response = await fetch(`${api}/${booking ? "booking-checkout" : "checkout"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...billing, ...(booking ? { token: booking.token, resume_sandbox_checkout: resume } : { hotel_id: hotel?.hotel_id }) }),
      });
      const checkout = await readResponse<Checkout>(response);
      if (checkout?.checkout_url !== sandboxUrl || paymentFields.some((key) => !checkout[key])) {
        throw new Error("The server returned an incomplete sandbox checkout.");
      }

      setPrepared(checkout);
      onPrepared?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start sandbox checkout.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="payhere-panel payhere-checkout" aria-labelledby="payhere-title">
      <div className="payhere-heading">
        <h2 id="payhere-title">{booking ? `Pay for booking #${booking.id} (sandbox)` : "PayHere sandbox booking"}</h2>
        <button type="button" onClick={onClose} disabled={busy}>Close</button>
      </div>
      {error && <p role="alert" className="payhere-error">{error}</p>}
      {!hotel && !booking && !error && <p role="status">Loading the sandbox hotel…</p>}
      {prepared ? (
        <form ref={gatewayForm} action={sandboxUrl} method="post" target="_self">
          {paymentFields.map((key) => <input key={key} type="hidden" name={key} value={prepared[key]} />)}
          <p role="status">Opening PayHere Sandbox. Use the button below if this page stays open.</p>
          <button type="submit">Continue to PayHere Sandbox</button>
        </form>
      ) : billing ? (
        <div>
          <p>Billing details are ready. Open PayHere Sandbox to enter the test payment details.</p>
          <button type="button" disabled={busy} onClick={() => void openGateway()}>{busy ? "Opening PayHere…" : "Open PayHere Sandbox"}</button>{" "}
          <button type="button" disabled={busy} onClick={() => { setBilling(null); setError(""); }}>Edit billing details</button>
        </div>
      ) : (hotel || booking) && (
        <form onSubmit={reviewBilling}>
          <p><strong>{booking?.hotel_name ?? hotel?.hotel_name}</strong> · LKR {booking
            ? Number(booking.total_lkr).toFixed(2)
            : `${Number(hotel?.price_per_night).toFixed(2)} per night`}</p>
          <fieldset disabled={busy}>
            {!booking && <>
            <label>Check-in<input name="check_in" type="date" min={today} value={checkIn} onChange={(event) => {
              const date = event.target.value;
              setCheckIn(date);
              setError("");
              if (date && checkOut <= date) {
                setCheckOut(nextDate(date));
              }
            }} required /></label>
            <label>Check-out<input name="check_out" type="date" min={earliestCheckOut} value={checkOut} onChange={(event) => {
              setCheckOut(event.target.value);
              setError("");
            }} required /></label>
            <label>Full name<input name="customer_name" autoComplete="name" maxLength={150} required /></label>
            <label>Email<input name="customer_email" type="email" autoComplete="email" required /></label>
            </>}
            <label>Phone<input name="customer_phone" type="tel" autoComplete="tel" pattern="\+?[0-9]{9,15}" maxLength={15} title="Enter 9 to 15 digits, optionally starting with +" required /></label>
            <label>Address<input name="customer_address" autoComplete="street-address" minLength={3} maxLength={255} required /></label>
            <label>City<input name="customer_city" autoComplete="address-level2" minLength={2} maxLength={100} required /></label>
            <label>Country<input name="customer_country" autoComplete="country-name" defaultValue="Sri Lanka" minLength={2} maxLength={100} required /></label>
          </fieldset>
          {!booking && hotel && nights > 0 && <p><strong>Demo total</strong> · LKR {(nights * Number(hotel.price_per_night)).toFixed(2)}</p>}
          <button type="submit" disabled={busy}>Review billing details</button>
        </form>
      )}
    </section>
  );
}
