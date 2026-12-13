import { useEffect, useRef, useState } from "react";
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
  air_conditioned: boolean; photo_url: string | null; nightly_lkr: string;
};
type AvailableRoom = Room & { rooms_left: number; recommended_quantity: number; total_lkr: string };
type Catalog<T extends Room = Room> = { status: "open" | "not_open"; policy?: string; rooms: T[] };
const money = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });

async function fetchAvailability(hotelId: number, checkIn: string, checkOut: string, adults: number, children: number, signal?: AbortSignal): Promise<Catalog<AvailableRoom>> {
  const query = new URLSearchParams({ check_in: checkIn, check_out: checkOut, adults: String(adults), children: String(children) });
  const response = await fetch(`${api}/rooms/availability/${hotelId}?${query}`, { signal });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail : "Check your dates and guest count.");
  return result;
}

export type HotelStay = { hotel_id: number; check_in: string; check_out: string; adults: number; children: number; max_nightly_lkr?: number | null };
export type HotelReceipt = { id: number; payment_token: string | null; check_in: string; check_out: string };

export default function HotelBookingForm({ hotel, onClose, stay, onBooked, initialRoomId }: {
  hotel: HotelLocation;
  onClose: () => void;
  stay?: HotelStay;
  onBooked?: (receipt: HotelReceipt) => void;
  initialRoomId?: number;
}) {
  const [details, setDetails] = useState<BookingDetails>({
    customer_name: "", customer_email: "", check_in: stay?.check_in ?? "", check_out: stay?.check_out ?? "",
  });
  const [review, setReview] = useState(false);
  const [booking, setBooking] = useState<{ id: number; payment_token: string | null } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(Boolean(stay));
  const [adults, setAdults] = useState(stay?.adults ?? 2);
  const [children, setChildren] = useState(stay?.children ?? 0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [availability, setAvailability] = useState<Catalog<AvailableRoom> | null>(null);
  const [selected, setSelected] = useState<AvailableRoom | null>(null);
  const [ac, setAc] = useState("all");
  const submitting = useRef(false);
  const requestKey = useRef<string | null>(null);
  const contactForm = useRef<HTMLFormElement>(null);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Colombo" });
  const roomResults = availability ?? catalog;
  const visibleRooms = (roomResults?.rooms ?? []).filter(
    (room) => (ac === "all" || (ac === "ac") === room.air_conditioned)
      && (!stay?.max_nightly_lkr || Number(room.nightly_lkr) <= stay.max_nightly_lkr)
  );

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${api}/rooms/catalog/${hotel.id}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to load room details.");
        const data: Catalog = await response.json();
        if (!controller.signal.aborted) setCatalog(data);
      }).catch(() => {
        if (!controller.signal.aborted) setCatalogError("Unable to load room details.");
      });
    return () => controller.abort();
  }, [hotel.id, catalogRetry]);

  useEffect(() => {
    if (!stay) return;
    const controller = new AbortController();
    fetchAvailability(hotel.id, stay.check_in, stay.check_out, stay.adults, stay.children, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setAvailability(result);
        if (initialRoomId == null) return;
        const room = result.rooms.find((option) => option.id === initialRoomId
          && option.rooms_left >= option.recommended_quantity
          && (!stay.max_nightly_lkr || Number(option.nightly_lkr) <= stay.max_nightly_lkr));
        if (room) {
          setSelected(room);
          requestAnimationFrame(() => contactForm.current?.scrollIntoView({ block: "nearest" }));
        } else {
          setError("That room option is no longer available for your dates and budget.");
        }
      })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [hotel.id, stay, initialRoomId]);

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
      setAvailability(await fetchAvailability(hotel.id, details.check_in, details.check_out, adults, children));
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
    requestKey.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`${api}/bookings/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey.current },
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
      onBooked?.(result);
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
        <h2>{booking ? "Booking request" : review ? "Review your booking" : "Rooms"} · {hotel.name}</h2>
        <button type="button" onClick={onClose} disabled={busy}>Close</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {stay?.max_nightly_lkr && !booking && <p>Nightly budget per room: {money.format(stay.max_nightly_lkr)}</p>}
      {booking ? (
        <>
          <p role="status">Booking #{booking.id} submitted. Awaiting hotel approval.</p>
          {booking.payment_token && !onBooked && <BookingPaymentCard token={booking.payment_token} />}
        </>
      ) : review ? (
        <div className="booking-review">
          <dl>
            <dt>Full name</dt><dd>{details.customer_name}</dd>
            <dt>Booking and payment email</dt><dd>{details.customer_email}</dd>
            <dt>Check-in</dt><dd>{details.check_in}</dd>
            <dt>Check-out</dt><dd>{details.check_out}</dd>
            <dt>Guests</dt><dd>{adults} adults, {children} children</dd>
            <dt>Rooms</dt><dd>{selected?.recommended_quantity} × {selected?.name}{selected && ` · ${selected.air_conditioned ? "AC" : "Non-AC"} · ${selected.beds}`}</dd>
            <dt>Total in Sri Lankan rupees (LKR)</dt><dd>{selected ? money.format(Number(selected.total_lkr)) : ""}</dd>
            <dt>Cancellation policy</dt><dd>{availability?.policy}</dd>
          </dl>
          <p>Check the email address. The payment link will be sent there after approval.</p>
          <button type="button" className="travel-secondary" disabled={busy} onClick={() => setReview(false)}>Edit details</button>{" "}
          <button type="button" className="travel-primary" disabled={busy} onClick={() => void submitBooking()}>
            {busy ? "Submitting…" : "Confirm booking request"}
          </button>
        </div>
      ) : (
        <>
        {roomResults?.status !== "not_open" && <form onSubmit={(event) => void findRooms(event)}>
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
        </form>}
        {!roomResults && !catalogError && <p role="status">Loading room types…</p>}
        {!roomResults && catalogError && <p role="alert">{catalogError}{" "}
          <button type="button" onClick={() => { setCatalogError(""); setCatalogRetry((value) => value + 1); }}>Retry</button>
        </p>}
        {roomResults?.status === "not_open" && <p>Online booking is currently unavailable for this hotel.</p>}
        {roomResults?.status === "open" && (
          <section aria-label="Room options">
            <p>{availability ? "Hotel approval is required before payment." : "Choose your dates and guest count to see which rooms are available."}</p>
            {!roomResults.rooms.length && <p>This hotel has no listed room types right now.</p>}
            {roomResults.rooms.length > 0 && <>
            <label>Air conditioning <select value={ac} onChange={(event) => setAc(event.target.value)}>
              <option value="all">All rooms</option><option value="ac">AC</option><option value="non-ac">Non-AC</option>
            </select></label>
            {!visibleRooms.length && <p>No room types match this filter.</p>}
            <div className="room-options">
              {visibleRooms.map((room) => {
                const live = availability?.rooms.find((option) => option.id === room.id);
                return <article key={room.id} className="room-option customer-room-option">
                  {room.photo_url && <img src={room.photo_url} alt={room.name} loading="lazy" referrerPolicy="no-referrer" />}
                  <h3>{room.name}</h3>
                  <dl className="customer-room-facts">
                    <div><dt>Air conditioning</dt><dd>{room.air_conditioned ? "AC" : "Non-AC"}</dd></div>
                    <div><dt>Beds</dt><dd>{room.beds}</dd></div>
                    <div><dt>Capacity</dt><dd>Up to {room.capacity} guests per room</dd></div>
                  </dl>
                  {room.amenities && <p>{room.amenities}</p>}
                  <p><strong>{money.format(Number(room.nightly_lkr))}</strong> per room, per night</p>
                  {live && <>
                    <p className="customer-room-availability">{live.rooms_left === 0 ? "Sold out for these dates" : `${live.rooms_left} available for these dates`}</p>
                    {live.rooms_left > 0 && live.rooms_left < live.recommended_quantity && <p>Insufficient rooms for this group</p>}
                    {live.rooms_left >= live.recommended_quantity && (
                    <>
                      <p><strong>{money.format(Number(live.total_lkr))}</strong> total for {live.recommended_quantity} {live.recommended_quantity === 1 ? "room" : "rooms"}</p>
                      <button type="button" aria-pressed={selected?.id === room.id} onClick={() => setSelected(live)}>
                        {selected?.id === room.id ? "Selected" : live.recommended_quantity === 1 ? "Select room" : "Select rooms"}
                      </button>
                    </>
                    )}
                  </>}
                </article>;
              })}
            </div>
            </>}
          </section>
        )}
        {selected && <form ref={contactForm} onSubmit={reviewDetails}>
          {initialRoomId != null && <p><strong>{selected.name}</strong> · {selected.recommended_quantity} room(s) · {money.format(Number(selected.total_lkr))} total</p>}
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
