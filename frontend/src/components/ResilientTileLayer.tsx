import { useState } from "react";
import { TileLayer } from "react-leaflet";

const openStreetMap = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
};
// These settings point to the existing backend tile endpoint.
const tomTomUrl = import.meta.env.VITE_BACKUP_MAP_TILE_URL?.trim();
const tomTomAttribution = import.meta.env.VITE_BACKUP_MAP_ATTRIBUTION?.trim();
const tomTom = tomTomUrl && tomTomAttribution
  ? { url: tomTomUrl, attribution: tomTomAttribution }
  : null;

export default function ResilientTileLayer() {
  const [provider, setProvider] = useState(tomTom ?? openStreetMap);
  const [unavailable, setUnavailable] = useState(false);

  return (
    <TileLayer
      key={provider.url}
      url={provider.url}
      attribution={`${provider.attribution}${unavailable ? " | Some map tiles could not load" : ""}`}
      maxZoom={19}
      eventHandlers={{
        tileerror: () => {
          if (provider !== openStreetMap) {
            setProvider(openStreetMap);
          } else {
            setUnavailable(true);
          }
        },
        tileload: () => setUnavailable(false),
      }}
    />
  );
}
