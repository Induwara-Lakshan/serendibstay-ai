import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { BookingPaymentCard } from "./PayHereCheckout";
import type { HotelLocation } from "./GoogleHotelMap";

type BookingDetails = {
  customer_name: string;
  customer_email: string;
  check_in: string;
  check_out: string;
};

const api = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");

type Room = {
  id: number; name: string; capacity: number; beds: string; amenities: string;
  air_conditioned: boolean; photo_url: string | null; rooms_left: number;
  recommended_quantity: number; nightly_lkr: string; total_lkr: string;
};
type Availability = { status: "open" | "not_open"; policy?: string; rooms: Room[] };

export default function HotelBookingForm({ hotel, onClose }: {
  hotel: HotelLocation;
  onClose: () => void;
}) {
  const [details, setDetails] = useState<BookingDetails>({
    customer_name: "", customer_email: "", check_in: "", check_out: "",
  });
  const [review, setReview] = useState(false);
  const [booking, setBooking] = useState<{ id: number; payment_token: string | null } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [selected, setSelected] = useState<Room | null>(null);
  const [ac, setAc] = useState("all");
  const submitting = useRef(false);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" });

  function update(field: keyof BookingDetails, value: string) {
    setDetails((previous) => ({ ...previous, [field]: value }));
    if (field === "check_in" || field === "check_out") {
      setAvailability(null);
      setSelected(null);
    }
    setError("");
  }

  async function findRooms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setAvailability(null);
    setSelected(null);
    try {
      const query = new URLSearchParams({
        check_in: details.check_in, check_out: details.check_out, adults: String(adults), children: String(children),
      });
      const response = await fetch(`${api}/rooms/availability/${hotel.id}?${query}`);
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail : "Check your dates and guest count.");
      setAvailability(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to check availability.");
    } finally {
      setBusy(false);
    }
  }

  function reviewDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details.customer_name.trim()) {
      setError("Enter your full name.");
      return;
    }
    if (details.check_in < today || details.check_out <= details.check_in) {
      setError("Choose a future stay with check-out after check-in.");
      return;
    }
    setDetails({ ...details, customer_name: details.customer_name.trim(), customer_email: details.customer_email.trim() });
    setError("");
    setReview(true);
  }

  async function submitBooking() {
    if (submitting.current || booking || !selected) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${api}/bookings/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...details, hotel_id: hotel.id, adults, children, room_type_id: selected.id,
          room_quantity: selected.recommended_quantity, expected_total_lkr: selected.total_lkr,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409) {
          setReview(false);
          setAvailability(null);
          setSelected(null);
        }
        throw new Error(typeof result.detail === "string" ? result.detail
          : result.detail?.[0]?.msg || "Unable to submit this booking. Check your details and try again.");
      }
      setBooking(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to submit this booking.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="payhere-panel hotel-booking-form" aria-label={`Book ${hotel.name}`}>
      <div className="payhere-heading">
        <h2>{review ? "Confirm your booking details" : "Booking details"} · {hotel.name}</h2>
        <button type="button" onClick={onClose} disabled={busy}>Close</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {booking ? (
        <>
          <p role="status">Booking #{booking.id} submitted. Awaiting hotel approval.</p>
          {booking.payment_token && <BookingPaymentCard token={booking.payment_token} />}
        </>
      ) : review ? (
        <>
          <dl>
            <dt>Full name</dt><dd>{details.customer_name}</dd>
            <dt>Payment email</dt><dd>{details.customer_email}</dd>
            <dt>Check-in</dt><dd>{details.check_in}</dd>
            <dt>Check-out</dt><dd>{details.check_out}</dd>
            <dt>Guests</dt><dd>{adults} adults, {children} children</dd>
            <dt>Rooms</dt><dd>{selected?.recommended_quantity} × {selected?.name}</dd>
            <dt>Total</dt><dd>LKR {selected?.total_lkr}</dd>
            <dt>Cancellation policy</dt><dd>{availability?.policy}</dd>
          </dl>
          <p>Check the email address. The payment link will be sent there after approval.</p>
          <button type="button" disabled={busy} onClick={() => setReview(false)}>Edit details</button>{" "}
          <button type="button" disabled={busy} onClick={() => void submitBooking()}>
            {busy ? "Submitting…" : "Confirm booking request"}
          </button>
        </>
      ) : (
        <>
        <form onSubmit={(event) => void findRooms(event)}>
          <fieldset disabled={busy}>
            <label>Check-in<input type="date" value={details.check_in} min={today} required
              onChange={(event) => update("check_in", event.target.value)} /></label>
            <label>Check-out<input type="date" value={details.check_out} min={details.check_in || today} required
              onChange={(event) => update("check_out", event.target.value)} /></label>
            <label>Adults<input type="number" min={1} max={100} value={adults} required onChange={(event) => {
              setAdults(Number(event.target.value)); setAvailability(null); setSelected(null);
            }} /></label>
            <label>Children<input type="number" min={0} max={99} value={children} required onChange={(event) => {
              setChildren(Number(event.target.value)); setAvailability(null); setSelected(null);
            }} /></label>
          </fieldset>
          <button type="submit" disabled={busy}>{busy ? "Checking rooms…" : "Check availability"}</button>
        </form>
        {availability?.status === "not_open" && <p>Online booking is currently unavailable for this hotel.</p>}
        {availability?.status === "open" && (
          <section aria-label="Room options">
            <p>Hotel approval is required before payment.</p>
            <label>Air conditioning <select value={ac} onChange={(event) => setAc(event.target.value)}>
              <option value="all">All rooms</option><option value="ac">AC</option><option value="non-ac">Non-AC</option>
            </select></label>
            {!availability.rooms.some((room) => ac === "all" || (ac === "ac") === room.air_conditioned)
              && <p>No room types match this filter.</p>}
            <div className="room-options">
              {availability.rooms.filter((room) => ac === "all" || (ac === "ac") === room.air_conditioned).map((room) => (
                <article key={room.id} className="room-option">
                  {room.photo_url && <img src={room.photo_url} alt={room.name} loading="lazy" referrerPolicy="no-referrer" />}
                  <h3>{room.name}</h3>
                  <p>{room.air_conditioned ? "AC" : "Non-AC"} · Up to {room.capacity} guests per room · {room.beds}</p>
                  {room.amenities && <p>{room.amenities}</p>}
                  <p>{room.rooms_left === 0 ? "Sold out" : `${room.rooms_left} available`}</p>
                  {room.rooms_left < room.recommended_quantity ? <p>Insufficient rooms for this group</p> : (
                    <>
                      <p>LKR {room.nightly_lkr} per night · LKR {room.total_lkr} for {room.recommended_quantity} room(s) for the stay</p>
                      <button type="button" aria-pressed={selected?.id === room.id} onClick={() => setSelected(room)}>
                        {selected?.id === room.id ? "Selected" : "Select rooms"}
                      </button>
                    </>
                  )}
                </article>
              ))}
            </div>
          </section>
        )}
        {selected && <form onSubmit={reviewDetails}>
          <fieldset>
            <label>Full name<input value={details.customer_name} autoComplete="name" maxLength={150} required
              onChange={(event) => update("customer_name", event.target.value)} /></label>
            <label>Customer email<input type="email" value={details.customer_email} autoComplete="email" required
              onChange={(event) => update("customer_email", event.target.value)} /></label>
          </fieldset>
          <button type="submit">Review booking details</button>
        </form>}
        </>
      )}
    </section>
  );
}
