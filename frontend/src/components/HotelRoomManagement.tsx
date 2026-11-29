import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { hotelStaffRequest } from "./HotelPortal";

export type InventoryRoom = {
  id: number; name: string; capacity: number; beds: string; amenities: string;
  air_conditioned: boolean; photo_url: string | null; nightly_lkr: string; stock: number; active: boolean;
};
type Block = { id: number; room_type_id: number; start_date: string; end_date: string; quantity: number; reason: string };
type Inventory = { status: string; policy: string; review_note: string; rooms: InventoryRoom[]; blocks: Block[] };
const labels: Record<string, string> = {
  draft: "Draft", submitted: "Awaiting admin review", approved: "Approved",
  changes_requested: "Changes requested", paused: "Paused",
};

export default function HotelRoomManagement({ token }: { token: string }) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [editing, setEditing] = useState<InventoryRoom | null>(null);
  const [formVersion, setFormVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    hotelStaffRequest("/rooms/staff", { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } })
      .then(setInventory).catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [token]);

  async function mutate(path: string, method: string, data?: object) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      await hotelStaffRequest(path, { method, headers, body: data ? JSON.stringify(data) : undefined });
      setInventory(await hotelStaffRequest("/rooms/staff", { headers }));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save the change.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const saved = await mutate(editing ? `/rooms/staff/types/${editing.id}` : "/rooms/staff/types", editing ? "PUT" : "POST", {
      name: fields.get("name"), capacity: Number(fields.get("capacity")), beds: fields.get("beds"),
      amenities: fields.get("amenities"), air_conditioned: fields.get("ac") === "yes",
      photo_url: fields.get("photo_url") || null, nightly_lkr: fields.get("nightly_lkr"),
      stock: Number(fields.get("stock")), active: fields.has("active"),
    });
    if (saved) { setEditing(null); setFormVersion((value) => value + 1); }
  }

  async function addBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const saved = await mutate(`/rooms/staff/types/${fields.get("room_id")}/blocks`, "POST", {
      start_date: fields.get("start_date"), end_date: fields.get("end_date"),
      quantity: Number(fields.get("quantity")), reason: fields.get("reason"),
    });
    if (saved) form.reset();
  }

  return (
    <section className="room-management" aria-label="Manage rooms">
      <h2>Manage Rooms</h2>
      {error && <p role="alert">{error}</p>}
      {!inventory && !error && <p role="status">Loading inventory…</p>}
      {inventory && <>
        <p>Online booking setup · <strong>{labels[inventory.status] ?? inventory.status}</strong></p>
        {inventory.review_note && <p>Admin note: {inventory.review_note}</p>}
        <div className="room-options">
          {inventory.rooms.map((room) => <article key={room.id} className="room-option">
            <h3>{room.name}</h3>
            <p>{room.air_conditioned ? "AC" : "Non-AC"} · {room.capacity} guests · {room.stock} rooms · {room.active ? "Listed" : "Hidden"}</p>
            <p>LKR {room.nightly_lkr} per night</p>
            <button type="button" disabled={busy || inventory.status === "submitted"} onClick={() => {
              setEditing(room); setFormVersion((value) => value + 1);
            }}>Edit room type</button>
          </article>)}
        </div>
        {inventory.status !== "submitted" && (
          <form key={formVersion} onSubmit={(event) => void saveRoom(event)}>
            <h3>{editing ? `Edit ${editing.name}` : "Add a room type"}</h3>
            <fieldset disabled={busy}>
              <label>Room type name<input name="name" maxLength={100} defaultValue={editing?.name} required /></label>
              <label>Air conditioning<select name="ac" defaultValue={editing?.air_conditioned === false ? "no" : "yes"}><option value="yes">AC</option><option value="no">Non-AC</option></select></label>
              <label>Guests per room<input name="capacity" type="number" min={1} max={20} defaultValue={editing?.capacity} required /></label>
              <label>Bed configuration<input name="beds" maxLength={150} defaultValue={editing?.beds} placeholder="1 double bed" required /></label>
              <label>Total rooms of this type<input name="stock" type="number" min={1} max={1000} defaultValue={editing?.stock} required /></label>
              <label>Full price per room per night (LKR)<input name="nightly_lkr" type="number" min="0.01" max="99999999.99" step="0.01" defaultValue={editing?.nightly_lkr} required /></label>
              <label>Amenities<input name="amenities" maxLength={300} defaultValue={editing?.amenities} placeholder="Breakfast, Wi-Fi" /></label>
              <label>Photo URL (HTTPS)<input name="photo_url" type="url" maxLength={500} defaultValue={editing?.photo_url ?? ""} /></label>
              <label><input name="active" type="checkbox" defaultChecked={editing?.active ?? true} /> List this room type</label>
            </fieldset>
            <button type="submit" disabled={busy}>Save room type</button>{" "}
            {editing && <button type="button" onClick={() => { setEditing(null); setFormVersion((value) => value + 1); }}>Cancel edit</button>}
          </form>
        )}
        {inventory.status !== "approved" && inventory.status !== "submitted" && (
          <form onSubmit={(event) => {
            event.preventDefault();
            void mutate("/rooms/staff/submit", "POST", { policy: new FormData(event.currentTarget).get("policy") });
          }}>
            <h3>Submit online booking setup</h3>
            <label>Cancellation policy<textarea name="policy" maxLength={1000} defaultValue={inventory.policy} required /></label>
            <button type="submit" disabled={busy || !inventory.rooms.some((room) => room.active)}>Submit for review</button>
          </form>
        )}
        {inventory.rooms.length > 0 && <form onSubmit={(event) => void addBlock(event)}>
          <h3>Block rooms for offline reservations or maintenance</h3>
          <fieldset disabled={busy}>
            <label>Room type<select name="room_id">{inventory.rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
            <label>Start date<input name="start_date" type="date" required /></label>
            <label>Available again on<input name="end_date" type="date" required /></label>
            <label>Rooms to block<input name="quantity" type="number" min={1} max={1000} required /></label>
            <label>Reason<select name="reason">
              <option value="phone">Phone booking</option><option value="whatsapp">WhatsApp booking</option>
              <option value="walk_in">Walk-in booking</option><option value="maintenance">Maintenance</option><option value="other">Other</option>
            </select></label>
          </fieldset>
          <button type="submit" disabled={busy}>Block rooms</button>
        </form>}
        <h3>Current and upcoming room blocks</h3>
        {inventory.blocks.length === 0 && <p>No room blocks.</p>}
        <ul>{inventory.blocks.map((block) => <li key={block.id}>
          {inventory.rooms.find((room) => room.id === block.room_type_id)?.name} · {block.quantity} room(s) · {block.start_date} to {block.end_date} · {block.reason.replace("_", " ")}{" "}
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm("Release these rooms back to inventory?")) void mutate(`/rooms/staff/blocks/${block.id}`, "DELETE");
          }}>Release block</button>
        </li>)}</ul>
      </>}
    </section>
  );
}
