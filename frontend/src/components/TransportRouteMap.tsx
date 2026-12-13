import { MapContainer, Marker as LeafletMarker, Polyline, Tooltip, useMap as useLeafletMap } from "react-leaflet";
import ResilientTileLayer from "./ResilientTileLayer";
import GoogleMapAvailability from "./GoogleMapAvailability";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { APIProvider, Map, Marker, useMap } from "@vis.gl/react-google-maps";

interface Location {
  latitude: number;
  longitude: number;
  name?: string;
}

export interface TransportRouteData {
  pickup: Location;
  destination: Location;
  distance_km: number;
  duration_minutes: number;
  geometry: {
    type: "LineString";
    coordinates: number[][];
  };
}

interface Props {
  readOnly?: boolean;
  route: TransportRouteData;
  onRouteChange: (route: TransportRouteData | null) => void;
}

type LatLng = { lat: number; lng: number };

function RouteOverlay({ positions }: { positions: LatLng[] }) {
  const map = useMap();

  useEffect(() => {
    if (!map || positions.length < 2) return;

    const line = new google.maps.Polyline({
      path: positions,
      strokeColor: "#2563eb",
      strokeOpacity: 0.95,
      strokeWeight: 5,
      map,
    });

    const bounds = new google.maps.LatLngBounds();
    positions.forEach((position) => bounds.extend(position));
    map.fitBounds(bounds, 35);

    return () => line.setMap(null);
  }, [map, positions]);

  return null;
}

function FitLeafletRoute({ positions }: { positions: LatLng[] }) {
  const map = useLeafletMap();
  useEffect(() => {
    if (positions.length >= 2) {
      map.fitBounds(positions.map(({ lat, lng }) => [lat, lng]), { padding: [35, 35] });
    }
  }, [map, positions]);
  return null;
}

const API_BASE_URL = "http://127.0.0.1:8001";

export default function TransportRouteMap({ route, onRouteChange, readOnly = false }: Props) {
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const useBackupMap = useCallback(() => setMapUnavailable(true), []);
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  const [pickup, setPickup] = useState(route.pickup);
  const [destination, setDestination] = useState(route.destination);
  const [calculatedRoute, setCalculatedRoute] = useState<TransportRouteData | null>(route);
  const [pickupName, setPickupName] = useState(route.pickup.name || "Pickup location");
  const [destinationName, setDestinationName] = useState(route.destination.name || "Destination");
  const [status, setStatus] = useState("");
  const routeRequest = useRef<AbortController | null>(null);
  const nameRequests = useRef<Partial<Record<"pickup" | "destination", AbortController>>>({});

  useEffect(() => () => {
    routeRequest.current?.abort();
    Object.values(nameRequests.current).forEach((request) => request.abort());
  }, []);

  useEffect(() => {
    if (pickup === route.pickup && destination === route.destination) return;

    const controller = new AbortController();
    routeRequest.current = controller;
    setCalculatedRoute(null);
    setStatus("Calculating driving route…");

    const calculate = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/transport/routes/calculate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pickup_latitude: pickup.latitude,
            pickup_longitude: pickup.longitude,
            destination_latitude: destination.latitude,
            destination_longitude: destination.longitude,
          }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Could not calculate a driving route. Try moving the pins closer to a road.");
        const result: TransportRouteData = await response.json();
        if (controller.signal.aborted) return;
        setCalculatedRoute({ ...result, pickup, destination });
        setStatus("");
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus(error instanceof Error ? error.message : "Routing service is unavailable.");
      }
    };
    void calculate();
    return () => controller.abort();
  }, [pickup, destination, route]);

  useEffect(() => {
    onRouteChange(calculatedRoute && {
      ...calculatedRoute,
      pickup: { ...calculatedRoute.pickup, name: pickupName },
      destination: { ...calculatedRoute.destination, name: destinationName },
    });
  }, [calculatedRoute, pickupName, destinationName, onRouteChange]);

  const movePin = async (target: "pickup" | "destination", point: LatLng | null) => {
    if (!point) return;
    const { lat, lng } = point;
    const current = target === "pickup" ? pickup : destination;
    if (lat === current.latitude && lng === current.longitude) return;

    routeRequest.current?.abort();
    setCalculatedRoute(null);
    const setPoint = target === "pickup" ? setPickup : setDestination;
    const setName = target === "pickup" ? setPickupName : setDestinationName;
    setPoint({ latitude: lat, longitude: lng });
    setName("Finding place name…");

    nameRequests.current[target]?.abort();
    const controller = new AbortController();
    nameRequests.current[target] = controller;
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    let name = "Selected on map";
    try {
      const response = await fetch(`${API_BASE_URL}/directions/reverse-geocode?${params}`, { signal: controller.signal });
      if (response.ok) {
        const result: { name: string | null } = await response.json();
        name = result.name || name;
      }
    } catch {
      // The route uses the selected coordinates even if name lookup fails.
    }
    if (!controller.signal.aborted) setName(name);
  };

  const geometry = calculatedRoute?.geometry;
  // GeoJSON/OSRM: [longitude, latitude] -> Google Maps: {lat, lng}
  const positions = useMemo<LatLng[]>(
    () =>
      (geometry?.coordinates ?? [])
        .filter(
          (point) =>
            Array.isArray(point) &&
            point.length >= 2 &&
            Number.isFinite(point[0]) &&
            Number.isFinite(point[1]) &&
            point[1] >= -90 &&
            point[1] <= 90 &&
            point[0] >= -180 &&
            point[0] <= 180
        )
        .map(([longitude, latitude]) => ({ lat: latitude, lng: longitude })),
    [geometry]
  );

  const pickupPosition: LatLng = {
    lat: pickup.latitude,
    lng: pickup.longitude,
  };
  const destinationPosition: LatLng = {
    lat: destination.latitude,
    lng: destination.longitude,
  };

  return (
    <div style={{ width: "100%", minWidth: 0, boxSizing: "border-box" }}>
      <div style={{ marginBottom: 12 }}>
        <strong>{pickupName} → {destinationName}</strong>
        {!readOnly && <p>Drag either pin to update the route.</p>}
        {status && <p role="status">{status}</p>}
      </div>

      <div
        style={{
          height: "clamp(280px, 48dvh, 420px)",
          width: "100%",
          minWidth: 0,
          borderRadius: 14,
          overflow: "hidden",
        }}
      >
        
{!apiKey || mapUnavailable ? (
  <MapContainer center={pickupPosition} zoom={12} style={{ width: "100%", height: "100%" }}>
    <ResilientTileLayer />
    {(["pickup", "destination"] as const).map((target) => (
      <LeafletMarker
        key={target}
        position={target === "pickup" ? pickupPosition : destinationPosition}
        draggable={!readOnly}
        eventHandlers={{ dragend: (event) => void movePin(target, event.target.getLatLng()) }}
      >
        <Tooltip permanent>{target === "pickup" ? pickupName : destinationName}</Tooltip>
      </LeafletMarker>
    ))}
    <Polyline positions={positions} pathOptions={{ color: "#2563eb", weight: 5 }} />
    <FitLeafletRoute positions={positions} />
  </MapContainer>
) : (
<APIProvider apiKey={apiKey} libraries={["places"]} onError={useBackupMap}>
  <GoogleMapAvailability tilesLoaded={tilesLoaded} onUnavailable={useBackupMap} />
  <Map
    defaultCenter={pickupPosition}
    defaultZoom={12}
    onTilesLoaded={() => setTilesLoaded(true)}
    gestureHandling="cooperative"
    style={{ width: "100%", height: "100%" }}
  >
    <Marker position={pickupPosition} title={`Pickup: ${pickupName}`} label="A" draggable={!readOnly} onDragEnd={(event) => void movePin("pickup", event.latLng?.toJSON() ?? null)} />
    <Marker position={destinationPosition} title={`Destination: ${destinationName}`} label="B" draggable={!readOnly} onDragEnd={(event) => void movePin("destination", event.latLng?.toJSON() ?? null)} />
    <RouteOverlay positions={positions} />
  </Map>
</APIProvider>
)}

      </div>
    </div>
  );
}
