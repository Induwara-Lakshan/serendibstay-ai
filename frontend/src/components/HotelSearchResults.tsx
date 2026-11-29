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
              <th scope="col">Availability</th>
              <th scope="col">Price per night</th>
              <th scope="col">Rating</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((hotel) => (
              <tr key={hotel.id} className={hotel.id === activeHotelId ? "hotel-search-selected" : undefined}>
                <th scope="row">
                  <button type="button" aria-pressed={hotel.id === activeHotelId}
                    onClick={() => setActiveHotelId(hotel.id)}>
                    {hotel.name}
                  </button>
                  {!hasHotelCoordinates(hotel) && <small>Exact location unavailable</small>}
                </th>
                <td>{hotel.district || "—"}</td>
                <td>{hotel.accommodation_type || "—"}</td>
                <td>{hotel.available == null ? "—" : hotel.available ? "Available" : "Unavailable"}</td>
                <td>{hotel.price_per_night == null ? "—" : "LKR " + hotel.price_per_night.toLocaleString()}</td>
                <td>{hotel.rating ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {activeHotel?.available === true && !bookingHotel && (
        <div className="hotel-booking-action">
          <strong>{activeHotel.name}</strong>
          <button type="button" onClick={() => setBookingHotel(activeHotel)}>Book this hotel</button>
        </div>
      )}
      {bookingHotel && <HotelBookingForm hotel={bookingHotel} onClose={() => setBookingHotel(null)} />}
      {activeHotelId !== null && (
        <GoogleHotelMap hotels={hotels} activeHotelId={activeHotelId}
          onHotelSelect={setActiveHotelId} onRouteRequest={onRouteRequest} />
      )}
    </section>
  );
}
