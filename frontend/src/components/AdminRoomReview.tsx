import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { hotelStaffRequest } from "./HotelPortal";
import type { InventoryRoom } from "./HotelRoomManagement";
import "./AdminRoomReview.css";

type Setup = { hotel_id: number; hotel_name: string; status: string; policy: string; review_note: string };
type Audit = { id: number; actor: string; action: string; details: string; created_at: string };
type Details = { rooms: InventoryRoom[]; history: Audit[] };
const statuses: Record<string, string> = { submitted: "Awaiting review", approved: "Approved", changes_requested: "Changes requested", paused: "Paused" };
const actions: Record<string, string> = { setup_submitted: "Setup submitted", room_added: "Room type added", room_updated: "Room type updated", block_added: "Room block added", block_removed: "Room block released" };
const money = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });
const dateTime = new Intl.DateTimeFormat("en-LK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Colombo" });

function auditDetails(value: string) {
  try { return JSON.stringify(JSON.parse(value), null, 2); }
  catch { return value; }
}

function adminHeaders() {
  return { Authorization: `Bearer ${sessionStorage.getItem("admin_access_token") ?? ""}` };
}

export default function AdminRoomReview() {
  const [queue, setQueue] = useState<Setup[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [decision, setDecision] = useState("approved");
  const selected = queue.find((item) => item.hotel_id === selectedId);

  useEffect(() => {
    const controller = new AbortController();
    hotelStaffRequest("/rooms/admin", { headers: adminHeaders(), signal: controller.signal })
      .then((rows: Setup[]) => setQueue([...rows].sort((a, b) =>
        Number(b.status === "submitted") - Number(a.status === "submitted") || a.hotel_name.localeCompare(b.hotel_name))))
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (selectedId === null) return;
    const controller = new AbortController();
    hotelStaffRequest(`/rooms/admin/${selectedId}`, { headers: adminHeaders(), signal: controller.signal })
      .then(setDetails).catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [selectedId, refresh]);

  async function review(event: FormEvent<HTMLFormElement>, hotelId: number) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await hotelStaffRequest(`/rooms/admin/${hotelId}/review`, {
        method: "POST", headers: { ...adminHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ decision: fields.get("decision"), note: fields.get("note") }),
      });
      setNotice(`${selected?.hotel_name ?? "Hotel"} · ${statuses[String(fields.get("decision"))]}`);
      setLoading(true);
      setRefresh((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save the decision.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-room-review" aria-labelledby="room-review-title">
    <header className="room-review-heading">
      <div><h2 id="room-review-title">Room Setup Review</h2>
        <p>{queue.filter((item) => item.status === "submitted").length} awaiting review</p></div>
      <button type="button" disabled={busy || loading} onClick={() => {
        setError(""); setLoading(true); setRefresh((value) => value + 1);
      }}>Refresh list</button>
    </header>
    {error && <p className="room-review-feedback" role="alert">{error}</p>}
    {notice && <p className="room-review-feedback" role="status">{notice}</p>}
    <div className="room-review-layout">
    <section className="room-review-card" aria-label="Hotel setups">
      <h3>Hotels</h3>
      {loading && <p role="status">Loading hotel setups…</p>}
      {!loading && !queue.length && !error && <p>No hotel room setups submitted yet.</p>}
      <ul className="room-review-queue">{queue.map((setup) => <li key={setup.hotel_id}>
        <button type="button" disabled={busy} aria-pressed={selectedId === setup.hotel_id} onClick={() => {
          if (setup.hotel_id === selectedId) return;
          setSelectedId(setup.hotel_id); setDetails(null); setError(""); setNotice(""); setDecision("approved");
        }}><strong>{setup.hotel_name}</strong><span className="room-review-status" data-status={setup.status}>{statuses[setup.status] ?? setup.status}</span></button>
      </li>)}</ul>
    </section>
    <div className="room-review-detail">
    {!selected && <p className="room-review-card">Select a hotel to review its room setup.</p>}
    {selected && !details && !error && <p className="room-review-card" role="status">Loading room details…</p>}
    {selected && details && <>
      <section className="room-review-card">
      <div className="room-review-heading"><h3>{selected.hotel_name}</h3>
        <span className="room-review-status" data-status={selected.status}>{statuses[selected.status] ?? selected.status}</span></div>
      <h4>Cancellation policy</h4>
      <p>{selected.policy}</p>
      {selected.review_note && <p><strong>Latest note</strong> · {selected.review_note}</p>}
      <h4>Room types ({details.rooms.length})</h4>
      <div className="room-review-types">{details.rooms.map((room) => <article key={room.id} className="room-review-type">
        {room.photo_url && <img src={room.photo_url} alt={room.name} loading="lazy" referrerPolicy="no-referrer" />}
        <div className="room-review-heading"><h4>{room.name}</h4><span>{room.active ? "Listed" : "Hidden"}</span></div>
        <dl><div><dt>Per night</dt><dd>{money.format(Number(room.nightly_lkr))}</dd></div>
          <div><dt>Room stock</dt><dd>{room.stock} rooms</dd></div>
          <div><dt>Capacity</dt><dd>{room.capacity} guests</dd></div>
          <div><dt>Air conditioning</dt><dd>{room.air_conditioned ? "AC" : "Non-AC"}</dd></div>
          <div><dt>Beds</dt><dd>{room.beds}</dd></div></dl>
        {room.amenities && <p>{room.amenities}</p>}
      </article>)}</div>
      </section>
      {["submitted", "approved"].includes(selected.status) && (
        <form className="room-review-card room-review-form" key={`${selected.hotel_id}:${selected.status}`} onSubmit={(event) => void review(event, selected.hotel_id)}>
          <h3>Review decision</h3>
          <label>Decision<select name="decision" value={selected.status === "approved" ? "paused" : decision} onChange={(event) => setDecision(event.target.value)}>
            {selected.status === "submitted" ? <>
              <option value="approved">Approve setup</option>
              <option value="changes_requested">Request changes</option>
            </> : <option value="paused">Pause online bookings</option>}
          </select></label>
          <label>Note for hotel staff<textarea name="note" rows={3} maxLength={500} required={selected.status === "approved" || decision === "changes_requested"}
            placeholder={selected.status === "approved" || decision === "changes_requested" ? "Explain what the hotel needs to address." : "Optional"} /></label>
          <button type="submit" disabled={busy || loading}>{busy ? "Saving…" : "Save decision"}</button>
        </form>
      )}
      <section className="room-review-card"><h3>Change history</h3>
      <ul className="room-review-history">{details.history.map((entry) => <li key={entry.id}>
        <details><summary><strong>{actions[entry.action] ?? statuses[entry.action] ?? entry.action.replaceAll("_", " ")}</strong>
          <span>{entry.actor} · {dateTime.format(new Date(entry.created_at))}</span></summary>
          <pre>{auditDetails(entry.details)}</pre>
        </details>
      </li>)}</ul></section>
    </>}
    </div>
    </div>
  </section>;
}
