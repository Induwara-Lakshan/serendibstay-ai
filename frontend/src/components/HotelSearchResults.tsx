import { useEffect, useMemo, useRef, useState } from "react";
import GoogleHotelMap, { hasHotelCoordinates } from "./GoogleHotelMap";
import type { HotelLocation, HotelRouteRequest } from "./GoogleHotelMap";
import HotelBookingForm from "./HotelBookingForm";
import type { HotelReceipt, HotelStay } from "./HotelBookingForm";

const PAGE_SIZE = 6;
const price = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR", maximumFractionDigits: 0 });
const roomPrice = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });

export type RoomShortlist = {
  stay: Omit<HotelStay, "hotel_id">;
  options: { hotel_id: number; room_id: number; name: string; beds: string; nightly_lkr: string; total_lkr: string; quantity: number }[];
};

export default function HotelSearchResults({
  hotels,
  highlightedHotelId,
  onRouteRequest,
  stay,
  shortlist,
  onBooked,
}: {
  hotels: HotelLocation[];
  highlightedHotelId?: number;
  onRouteRequest: (request: HotelRouteRequest) => void;
  stay?: HotelStay;
  shortlist?: RoomShortlist;
  onBooked?: (receipt: HotelReceipt, hotel: HotelLocation, stay?: HotelStay) => void;
}) {
  const [mapHotelId, setMapHotelId] = useState<number | null>(null);
  const [bookingHotel, setBookingHotel] = useState<HotelLocation | null>(() =>
    hotels.find((hotel) => hotel.id === stay?.hotel_id) ?? null);
  const pageSize = shortlist ? 3 : PAGE_SIZE;
  const [limit, setLimit] = useState(pageSize);
  const [roomId, setRoomId] = useState<number>();
  const detailPanel = useRef<HTMLDivElement>(null);
  const mapPanel = useRef<HTMLDialogElement>(null);
  const rows = [...hotels].sort((first, second) =>
    Number(second.id === highlightedHotelId) - Number(first.id === highlightedHotelId)
  );
  const mapHotel = hotels.find((hotel) => hotel.id === mapHotelId);
  const bookingHotelId = bookingHotel?.id;
  const bookingStay = useMemo(() => shortlist && bookingHotelId != null
    ? { ...shortlist.stay, hotel_id: bookingHotelId }
    : stay?.hotel_id === bookingHotelId ? stay : undefined, [shortlist, bookingHotelId, stay]);
  const optionCount = shortlist?.options.length ?? hotels.length;

  const mapOpen = Boolean(mapHotel);
  useEffect(() => {
    if (!mapOpen) return;
    const dialog = mapPanel.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [mapOpen]);

  function scrollToDetails() {
    requestAnimationFrame(() => detailPanel.current?.scrollIntoView({ block: "nearest" }));
  }

  function openRooms(hotelId: number) {
    setRoomId(undefined);
    setBookingHotel(hotels.find((hotel) => hotel.id === hotelId) ?? null);
    scrollToDetails();
  }

  function openMap(hotelId: number) {
    setMapHotelId(hotelId);
  }

  return (
    <section className="hotel-search-results travel-hotel-results" aria-label="Hotel search results">
      <div className="travel-results-heading">
        <h2>{shortlist ? "Available room options" : "Hotel options"}</h2>
        <span>{optionCount} {shortlist ? "room options" : hotels.length === 1 ? "property" : "properties"}</span>
      </div>
      <div className="travel-hotel-grid">
        {shortlist ? shortlist.options.slice(0, limit).map((room) => {
          const hotel = hotels.find((option) => option.id === room.hotel_id);
          if (!hotel) return null;
          return <article key={room.room_id} className="travel-hotel-card">
            <p className="travel-hotel-type">{hotel.name}{hotel.district ? ` · ${hotel.district}` : ""}</p>
            <h3>{room.name}</h3>
            <p className="travel-hotel-address">{room.beds || "Bed configuration not listed"}</p>
            <div className="travel-hotel-facts">
              <span>{roomPrice.format(Number(room.nightly_lkr))} / room / night</span>
              <strong>{roomPrice.format(Number(room.total_lkr))} total</strong>
            </div>
            {room.quantity > 1 && <p className="travel-hotel-address">{room.quantity} rooms included</p>}
            <div className="travel-hotel-actions">
              <button type="button" className="travel-primary" onClick={() => {
                openRooms(hotel.id);
                setRoomId(room.room_id);
              }}>Select room</button>
              {hasHotelCoordinates(hotel) && <button type="button" className="travel-secondary" onClick={() => openMap(hotel.id)}>View on map</button>}
            </div>
          </article>;
        }) : rows.slice(0, limit).map((hotel) => (
          <article key={hotel.id} className="travel-hotel-card">
            {hotel.accommodation_type && <p className="travel-hotel-type">{hotel.accommodation_type}</p>}
            <h3>{hotel.name}</h3>
            {(hotel.address || hotel.district) && <p className="travel-hotel-address">{hotel.address || hotel.district}</p>}
            <div className="travel-hotel-facts">
              {hotel.price_per_night == null
                ? <span>Check room prices</span>
                : <span><strong>{price.format(hotel.price_per_night)}</strong> / night</span>}
              {hotel.rating != null && <span aria-label={`Rating ${hotel.rating}`}>★ {hotel.rating}</span>}
            </div>
            <div className="travel-hotel-actions">
              <button type="button" className="travel-primary" onClick={() => openRooms(hotel.id)}>View rooms</button>
              {hasHotelCoordinates(hotel) && (
                <button type="button" className="travel-secondary" onClick={() => openMap(hotel.id)}>View on map</button>
              )}
            </div>
          </article>
        ))}
      </div>
      {limit < optionCount && (
        <button className="travel-secondary travel-show-more" type="button" onClick={() => setLimit((value) => value + pageSize)}>
          Show {Math.min(pageSize, optionCount - limit)} more {shortlist ? "room options" : "hotels"}
        </button>
      )}
      <div ref={detailPanel} className="travel-hotel-details">
        {bookingHotel && <HotelBookingForm key={`${bookingHotel.id}:${roomId ?? ""}`} hotel={bookingHotel}
          stay={bookingStay} initialRoomId={roomId}
          onBooked={onBooked ? (receipt) => onBooked(receipt, bookingHotel, bookingStay) : undefined}
          onClose={() => setBookingHotel(null)} />}
        {mapHotel && (
          <dialog ref={mapPanel} className="travel-hotel-map travel-map-dialog" aria-label={`Map of ${mapHotel.name}`}
            onCancel={(event) => { event.preventDefault(); setMapHotelId(null); }}>
            <div className="travel-results-heading">
              <h3>{mapHotel.name}</h3>
              <button type="button" className="travel-secondary" onClick={() => setMapHotelId(null)}>Close map</button>
            </div>
            <GoogleHotelMap hotels={hotels} activeHotelId={mapHotel.id}
              onHotelSelect={setMapHotelId}
              onRouteRequest={(request) => { setMapHotelId(null); onRouteRequest(request); }} />
          </dialog>
        )}
      </div>
    </section>
  );
}
