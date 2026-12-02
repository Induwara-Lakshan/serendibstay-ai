import { useState } from "react";
import GoogleHotelMap, { hasHotelCoordinates } from "./GoogleHotelMap";
import type { HotelLocation, HotelRouteRequest } from "./GoogleHotelMap";
import HotelBookingForm from "./HotelBookingForm";

export default function HotelSearchResults({
  hotels,
  highlightedHotelId,
  onRouteRequest,
}: {
  hotels: HotelLocation[];
  highlightedHotelId?: number;
  onRouteRequest: (request: HotelRouteRequest) => void;
}) {
  const [activeHotelId, setActiveHotelId] = useState<number | null>(null);
  const [bookingHotel, setBookingHotel] = useState<HotelLocation | null>(null);
  const activeHotel = hotels.find((hotel) => hotel.id === activeHotelId);
  function selectHotel(hotelId: number) {
    setActiveHotelId(hotelId);
    setBookingHotel(hotels.find((hotel) => hotel.id === hotelId) ?? null);
  }
  const rows = [...hotels].sort((first, second) =>
    Number(second.id === highlightedHotelId) - Number(first.id === highlightedHotelId)
  );

  return (
    <section className="hotel-search-results" aria-label="Hotel search results">
      <div className="hotel-search-table" role="region" aria-label="Hotel details" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Hotel</th>
              <th scope="col">District</th>
              <th scope="col">Type</th>
              <th scope="col">Rooms</th>
              <th scope="col">Price per night</th>
              <th scope="col">Rating</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((hotel) => (
              <tr key={hotel.id} className={hotel.id === activeHotelId ? "hotel-search-selected" : undefined}>
                <th scope="row">
                  <button type="button" aria-pressed={hotel.id === activeHotelId}
                    onClick={() => selectHotel(hotel.id)}>
                    {hotel.name}
                  </button>
                  {!hasHotelCoordinates(hotel) && <small>Exact location unavailable</small>}
                </th>
                <td>{hotel.district || "—"}</td>
                <td>{hotel.accommodation_type || "—"}</td>
                <td><button type="button" onClick={() => selectHotel(hotel.id)}>View rooms</button></td>
                <td>{hotel.price_per_night == null ? "—" : "LKR " + hotel.price_per_night.toLocaleString()}</td>
                <td>{hotel.rating ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {activeHotel && !bookingHotel && (
        <div className="hotel-booking-action">
          <strong>{activeHotel.name}</strong>
          <button type="button" onClick={() => selectHotel(activeHotel.id)}>View rooms</button>
        </div>
      )}
      {bookingHotel && <HotelBookingForm key={bookingHotel.id} hotel={bookingHotel} onClose={() => setBookingHotel(null)} />}
      {activeHotelId !== null && (
        <GoogleHotelMap hotels={hotels} activeHotelId={activeHotelId}
          onHotelSelect={selectHotel} onRouteRequest={onRouteRequest} />
      )}
    </section>
  );
}
