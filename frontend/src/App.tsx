import { useEffect, useRef, useState } from "react";

import type { FormEvent } from "react";

import ReactMarkdown from "react-markdown";

import remarkGfm from "remark-gfm";

import "./App.css";
import "./TravelChat.css";

import hotelBackground from "./assets/hotel-assistant-bg.png";

import ProviderRegistration from "./components/ProviderRegistration";

import AdminProviderApproval from "./components/AdminProviderApproval";
import AdminHotelManagement from "./components/AdminHotelManagement";
import AdminHotelStaff from "./components/AdminHotelStaff";
import HotelPortal, { clearHotelStaffSession } from "./components/HotelPortal";
import ChatHistory, { HistoryRequestError, historyRequest, readCustomerSession, storeCustomerSession } from "./components/ChatHistory";
import type { AccountLink, CustomerSession } from "./components/ChatHistory";
import AdminRoomReview from "./components/AdminRoomReview";

import ProviderLogin from "./components/ProviderLogin";

import ProviderDashboard from "./components/ProviderDashboard";

import AdminLogin from "./components/AdminLogin";
import PayHereCheckout, { BookingPaymentCard, PayHereReturn } from "./components/PayHereCheckout";



import HotelSearchResults from "./components/HotelSearchResults";
import type { RoomShortlist } from "./components/HotelSearchResults";
import type { HotelStay } from "./components/HotelBookingForm";
import { ChatTransportRequest, ChatTransportStatus } from "./components/ChatTransportRequest";
import type { TransportDraft, TransportReceipt } from "./components/ChatTransportRequest";
import type { HotelRouteRequest } from "./components/GoogleHotelMap";

import TransportRouteMap from "./components/TransportRouteMap";

import type { TransportRouteData } from "./components/TransportRouteMap";

type LocationCandidate = {

  name: string;

  latitude: number;

  longitude: number;

};

type RouteSelection = {

  pickup?: LocationCandidate;

  destination?: LocationCandidate;

  destination_name?: string;

  original_request?: string;

};

type Message = {

  role: "user" | "assistant";

  text: string;

  transport_route?: TransportRouteData | null;
  transport_providers?: TransportProviderResult[];
  booking_payment_token?: string;
  hotel_stay?: HotelStay;
  room_shortlist?: RoomShortlist;
  hotel_pickup_prompt?: string;
  transport_draft?: TransportDraft;
  transport_receipt?: TransportReceipt;
  show_hotel_reply?: boolean;

  location_candidates?: LocationCandidate[];

  location_role?: "pickup" | "destination";

  highlightedHotelId?: number;

  hotels?: {
  id: number;
  name: string;
  address?: string | null;
  district?: string | null;
  latitude?: number | null;
  longitude?: number | null;

  // Additional hotel details
  description?: string | null;
  accommodation_type?: string | null;
  price_per_night?: number | null;
  rating?: number | null;
  available?: boolean | null;
  registration_no?: string | null;
  licence_no?: string | null;
}[];

};

const TRANSPORT_START = "Help me find transport between two places in Sri Lanka.";

function isTransportStart(text: string) {
  const normalized = text.trim().toLowerCase().replace(/[.?!]+$/, "");
  return [
    TRANSPORT_START.toLowerCase().slice(0, -1),
    "help me find an airport transfer or private vehicle in sri lanka",
    "help me find a ride in sri lanka",
    "help me find a transport provider in sri lanka",
    "find transport",
  ].includes(normalized);
}

function transportContinuation(messages: Message[]): { index: number; kind: "pickup" | "providers" | "draft" | "location" } | null {
  let pickup: number | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const entry = messages[index];
    if (entry.transport_receipt || entry.booking_payment_token || entry.hotels?.length) break;
    if (entry.transport_draft && index === messages.length - 1) return { index, kind: "draft" };
    if (entry.location_candidates?.length && index === messages.length - 1) return { index, kind: "location" };
    if (entry.transport_providers?.some((provider) => provider.requestable)) return { index, kind: "providers" };
    if (entry.role === "assistant" && (
      entry.text.startsWith("Enter your **pickup location**, **drop-off location**")
      || entry.text.startsWith("Where would you like to be picked up and dropped off")
    )) {
      pickup ??= index;
      continue;
    }
    if (entry.role !== "user" || !isTransportStart(entry.text)) break;
  }
  return pickup == null ? null : { index: pickup, kind: "pickup" };
}

type TransportProviderResult = {
  id: number;
  provider_name: string;
  vehicle_type?: string;
  passenger_capacity?: number;
  requestable: boolean;
};

// Highlight only a hotel explicitly named in the user's request.
// Avoid guessing when the request is broad or multiple names match.
function findRequestedHotelId(
  request: string,
  hotels: NonNullable<Message["hotels"]>
): number | undefined {
  const normalize = (value: string) =>
    value
      .toLocaleLowerCase("en")
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");

  const normalizedRequest = ` ${normalize(request)} `;

  const matches = hotels.filter((hotel) => {
    const normalizedName = normalize(hotel.name);
    return (
      normalizedName.length > 0 &&
      normalizedRequest.includes(` ${normalizedName} `)
    );
  });

  if (matches.length === 0) return undefined;

  // Prefer the longest matching hotel name.
  // This avoids selecting a shorter name contained in a longer hotel name.
  matches.sort((a, b) => normalize(b.name).length - normalize(a.name).length);

  const best = matches[0];
  const second = matches[1];

  if (
    second &&
    normalize(best.name).length === normalize(second.name).length
  ) {
    return undefined;
  }

  return best.id;
}

function compactLocationName(name: string): string {

  const parts = name.split(",").map((part) => part.trim()).filter(Boolean);

  const street = parts[0] || "Location";

  const areas = parts.slice(1).filter((part) =>

    !/^(Sri Lanka|Western Province|Central Province|Colombo District|Kandy District|\d{4,5})$/i.test(part)

  );

  const useful = areas.filter((part) => !/^(L B Gate|St\\\\. Bastian)$/i.test(part));

  const area = useful.slice(0, 2).join(", ");

  return area ? `${street} — ${area}` : street;

}

type RouteSummaryFields = {

  pickup?: { name?: string };

  destination?: { name?: string };

  distance_km?: number;

  duration_minutes?: number;

};

function RouteResultCard({ route, readOnly = false }: { route: TransportRouteData; readOnly?: boolean }) {

  const [currentRoute, setCurrentRoute] = useState<TransportRouteData | null>(route);
  const info: RouteSummaryFields = currentRoute ?? {};

  const distance = typeof info.distance_km === "number" ? `${info.distance_km.toFixed(1)} km` : "—";

  const minutes = typeof info.duration_minutes === "number" ? Math.round(info.duration_minutes) : null;

  const duration = minutes === null ? "—" : minutes >= 60

    ? `${Math.floor(minutes / 60)} hr ${minutes % 60} min`

    : `${minutes} min`;

  return (

    <section className="route-result-card" aria-label="Calculated transport route">

      <div className="route-result-details" style={{ visibility: currentRoute ? "visible" : "hidden" }}>

        <div className="route-result-status"><span aria-hidden="true">✓</span> Route ready</div>

        <h3>Your journey at a glance</h3>

        <p className="route-result-subtitle">Driving route successfully calculated</p>

        <div className="route-result-stops">

          <div className="route-result-stop">

            <span className="route-result-dot pickup-dot" aria-hidden="true" />

            <div><small>FROM</small><strong>{info.pickup?.name ? compactLocationName(info.pickup.name) : "Pickup location"}</strong></div>

          </div>

          <div className="route-result-stop">

            <span className="route-result-dot destination-dot" aria-hidden="true" />

            <div><small>TO</small><strong>{info.destination?.name ? compactLocationName(info.destination.name) : "Destination"}</strong></div>

          </div>

        </div>

        <div className="route-result-metrics">

          <div><span>↗ Distance</span><strong>{distance}</strong></div>

          <div><span>◷ Estimated time</span><strong>{duration}</strong></div>

        </div>

        <p className="route-result-note">Travel time is an estimate and may vary with traffic.</p>

      </div>

      <div className="route-result-map"><TransportRouteMap route={route} onRouteChange={setCurrentRoute} readOnly={readOnly} /></div>

    </section>

  );

}

function App() {
  const bookingPaymentLink = new URLSearchParams(window.location.hash.slice(1)).get("booking_payment");
  const [payHereOpen, setPayHereOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const composerInput = useRef<HTMLInputElement>(null);
  const shortcutsToggle = useRef<HTMLButtonElement>(null);
  const [hotelRoute, setHotelRoute] = useState<TransportRouteData | null>(null);
  const [hotelRouteLoading, setHotelRouteLoading] = useState(false);
  const [hotelRouteError, setHotelRouteError] = useState("");

  // Identifies which hotel search owns the calculated route.
const [routeOwnerIndex, setRouteOwnerIndex] = useState<number | null>(null);
const hotelRouteRequestId = useRef(0);

  const handleHotelRouteRequest = async (
  request: HotelRouteRequest,
  ownerIndex: number
) => {
  const requestId = ++hotelRouteRequestId.current;

  setRouteOwnerIndex(ownerIndex);
  console.log("HOTEL ROUTE REQUEST:", request);

  setHotelRoute(null);
  setHotelRouteError("");
  setHotelRouteLoading(true);

  try {
    const response = await fetch(
      "http://127.0.0.1:8001/transport/routes/calculate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pickup_latitude: request.pickup.lat,
          pickup_longitude: request.pickup.lng,
          destination_latitude: request.destination.lat,
          destination_longitude: request.destination.lng,
        }),
      }
    );

    if (!response.ok) {
      throw new Error("Could not calculate the driving route.");
    }

    const route: TransportRouteData = await response.json();
    // Ignore results from outdated route requests.
if (requestId !== hotelRouteRequestId.current) {
  return;
}
   setHotelRoute({
  ...route,
  pickup: {
    ...route.pickup,
    name: request.pickupName || "Selected starting location",
  },
  destination: {
    ...route.destination,
    name: request.hotelName,
  },
} as TransportRouteData);
 } catch (error) {
  // Ignore errors from outdated route requests.
  if (requestId !== hotelRouteRequestId.current) {
    return;
  }

  setHotelRouteError(
    error instanceof Error
      ? error.message
      : "Routing service is unavailable."
  );
} finally {
  // Only the latest request can update the loading state.
  if (requestId === hotelRouteRequestId.current) {
    setHotelRouteLoading(false);
  }
}
}

  const [currentView, setCurrentView] = useState<

    | "chat"

    | "provider"

    | "providerLogin"

    | "providerDashboard"

    | "adminLogin"

    | "admin"
    | "hotelPortal"

  >(() => new URLSearchParams(window.location.hash.slice(1)).has("hotel_invite") ? "hotelPortal" : "chat");

  // Controls the right-side Access Portal drawer

  const [portalOpen, setPortalOpen] = useState(false);
  const [adminTab, setAdminTab] = useState<"hotels" | "providers" | "hotelStaff" | "roomReview">("hotels");

  const [message, setMessage] = useState("");
  const [customerSession, setCustomerSession] = useState(readCustomerSession);
  const [accountLink, setAccountLink] = useState<AccountLink | null>(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const verify = params.get("verify_chat_email");
    const reset = params.get("reset_chat_password");
    return verify ? { action: "verify", token: verify } : reset ? { action: "reset", token: reset } : null;
  });
  const [historyOpen, setHistoryOpen] = useState(Boolean(accountLink));
  const pendingCustomerMessage = useRef<string | null>(null);
  const [savedChatId, setSavedChatId] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState("");

  const [messages, setMessages] = useState<Message[]>([

    {

      role: "assistant",

      text: "Hello! I'm your SerendibStay AI Assistant. I can help you search hotels, make bookings, find transport, and request transport services.",

    },

  ]);

  const [loading, setLoading] = useState(false);
  const messageList = useRef<HTMLElement>(null);
  const isNewConversation = messages.length === 1 && !savedChatId && !loading;
  const latestMessage = messages.at(-1);
  const latestUserMessage = [...messages].reverse().find((entry) => entry.role === "user");
  const showDestinationOptions = !loading && latestMessage?.role === "assistant"
    && /\b(?:city|town|district|area|destination)\b/i.test(latestMessage.text)
    && /\b(?:which|where|tell me|what)\b/i.test(latestMessage.text)
    && /\bhotels?\b/i.test(latestUserMessage?.text ?? "")
    && !latestMessage.hotels?.length && !latestMessage.location_candidates?.length;

  useEffect(() => {
    const list = messageList.current;
    if (list) list.scrollTop = isNewConversation ? 0 : list.scrollHeight;
  }, [messages, loading, isNewConversation]);

  const sendingRef = useRef(false);
  const chatVersion = useRef(0);

  const routeSelectionRef = useRef<RouteSelection>({});

  const routeOriginalRef = useRef("");

  // =========================================================

  // CLEAR CHAT

  // =========================================================

  const clearChat = () => {
    if (sendingRef.current) return;
    chatVersion.current++;
    pendingCustomerMessage.current = null;
    setSavedChatId(null);
    setHistoryError("");
    setMessage("");

    // Invalidate any pending hotel route request.
++hotelRouteRequestId.current;

// Clear the route and its associated hotel search.
setHotelRoute(null);
setHotelRouteError("");
setHotelRouteLoading(false);
setRouteOwnerIndex(null);

    routeSelectionRef.current = {};

    routeOriginalRef.current = "";

    setMessages([

      {

        role: "assistant",

        text: "Hello! I'm your SerendibStay AI Assistant. I can help you search hotels, make bookings, find transport, and request transport services.",

      },

    ]);

  };

  // =========================================================

  // QUICK ACTION

  // =========================================================

  const addBookingReceipt = async (entry: Message, version: number) => {
    if (chatVersion.current === version) setMessages((previous) => [...previous, entry]);
    if (!customerSession || !savedChatId) return;
    try {
      await historyRequest(`/chats/${savedChatId}/messages`, customerSession.access_token, {
        method: "POST", body: JSON.stringify(entry),
      });
    } catch {
      if (chatVersion.current === version) setHistoryError("Your request was submitted, but its receipt could not be saved in chat history.");
    }
  };
  const renderedChatVersion = chatVersion.current;

  function resumeTransport() {
    const continuation = transportContinuation(messages);
    if (!continuation) return false;
    setShortcutsOpen(false);
    if (isTransportStart(message)) setMessage("");
    if (continuation.kind === "pickup") {
      composerInput.current?.focus();
    } else {
      const existing = document.getElementById(`travel-message-${continuation.index}`);
      const action = existing?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled)");
      action?.focus({ preventScroll: true });
      existing?.scrollIntoView({ block: "nearest" });
    }
    return true;
  }

  const handleQuickAction = (text: string) => {
    if (isTransportStart(text) && resumeTransport()) return;

    setMessage(text);
    setShortcutsOpen(false);
    composerInput.current?.focus();

  };

  // =========================================================

  // SEND CHAT MESSAGE

  // =========================================================

  // Both typed messages and candidate buttons use the same request flow.

  const submitChatMessage = async (text: string, selection?: RouteSelection, displayText?: string, newSession?: CustomerSession) => {

    const userMessage = text.trim();

if (!userMessage || sendingRef.current || (historyOpen && !newSession)) return;
const session = newSession ?? customerSession;
if (!session) {
  pendingCustomerMessage.current = userMessage;
  setHistoryOpen(true);
  return;
}
if (!selection && isTransportStart(userMessage) && resumeTransport()) return;

sendingRef.current = true;

// Invalidate any previous route request.
++hotelRouteRequestId.current;
setRouteOwnerIndex(null);



// Clear the previous route before starting a new chat request.
setHotelRoute(null);
setHotelRouteError("");
setHotelRouteLoading(false);

    // Snapshot history before adding the new user message.

    const history = (newSession ? [] : messages).map((item) => ({

      role: item.role,

      content: item.text,

    }));

    const userEntry: Message = { role: "user", text: displayText ?? userMessage };
    setMessages((previous) => [...previous, userEntry]);

    setMessage("");

    setLoading(true);
    setHistoryError("");
    let chatId = newSession ? null : savedChatId;

    async function saveEntry(entry: Message) {
      try {
        if (chatId) {
          await historyRequest(`/chats/${chatId}/messages`, session!.access_token, {
            method: "POST", body: JSON.stringify(entry),
          });
        } else if (entry.role === "user") {
          const chat = await historyRequest<{ id: string }>("/chats", session!.access_token, {
            method: "POST", body: JSON.stringify(entry),
          });
          chatId = chat.id;
          setSavedChatId(chat.id);
        }
      } catch (err) {
        if (entry.role === "user") throw err;
        setHistoryError(`A message was not saved. ${err instanceof Error ? err.message : ""}`);
      }
    }

    try {
      await saveEntry(userEntry);

      const response = await fetch("http\://127.0.0.1:8001/chat/", {

        method: "POST",

        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },

        body: JSON.stringify({ message: userMessage, history, ...(selection ? { route_selection: selection } : {}) }),

      });

      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new HistoryRequestError(typeof problem?.detail === "string" ? problem.detail : "The travel assistant is temporarily unavailable.", response.status);
      }

      const data: {

        reply: string;

        hotels?: Message["hotels"];

        transport_route?: TransportRouteData | null;
        transport_providers?: TransportProviderResult[];
        booking_payment_token?: string;
        hotel_stay?: HotelStay;
        room_shortlist?: RoomShortlist;
        transport_draft?: TransportDraft;
        show_hotel_reply?: boolean;

        location_candidates?: LocationCandidate[];

        location_role?: "pickup" | "destination";

      } = await response.json();

      const validHotels = (data.hotels ?? []).filter(

        (hotel) => typeof hotel.id === "number" && typeof hotel.name === "string" && hotel.name.trim().length > 0

      );

      // Clear the previous driving route when new hotel results arrive.
if (validHotels.length > 0) {
  setHotelRoute(null);
  setHotelRouteError("");
  setHotelRouteLoading(false);
}

      
      const validCandidates = (data.location_candidates ?? []).filter(

        (candidate) =>

          typeof candidate.name === "string" &&

          Number.isFinite(candidate.latitude) &&

          Number.isFinite(candidate.longitude)

      );

     

      // The route service may return coordinates without human-readable names.

      // Reuse the user's verified selections for display only; never change geometry.

      const routeWithNames = data.transport_route

        ? (() => {

            const route = data.transport_route as TransportRouteData & {

              pickup?: { name?: string };

              destination?: { name?: string };

            };

            const selected = selection ?? routeSelectionRef.current;

            return {

              ...route,

              pickup: {

                ...route.pickup,

                name: selected.pickup?.name || route.pickup?.name,

              },

              destination: {

                ...route.destination,

                name: selected.destination?.name || route.destination?.name,

              },

            } as TransportRouteData;

          })()

        : null;

      const assistantEntry: Message = {

          role: "assistant",

          text: data.reply || "The assistant returned an empty response.",

          hotels: validHotels,
          highlightedHotelId: findRequestedHotelId(userMessage, validHotels),

          transport_route: routeWithNames,
          transport_providers: data.transport_providers,
          booking_payment_token: data.booking_payment_token,
          hotel_stay: data.hotel_stay ?? undefined,
          room_shortlist: data.room_shortlist ?? undefined,
          transport_draft: data.transport_draft ?? undefined,
          show_hotel_reply: data.show_hotel_reply,

          location_candidates: validCandidates,

          location_role: data.location_role,

      };
      setMessages((previous) => [...previous, assistantEntry]);
      await saveEntry(assistantEntry);

    } catch (error) {
      if (error instanceof HistoryRequestError && error.status === 401) {
        sendingRef.current = false;
        storeCustomerSession(null);
        setCustomerSession(null);
        clearChat();
        setMessage(userMessage);
        pendingCustomerMessage.current = userMessage;
        setHistoryOpen(true);
        return;
      }

      console.error("Chat request error:", error);

      const failure: Message = { role: "assistant", text: error instanceof Error ? error.message : "The travel assistant is temporarily unavailable." };
      setMessages((previous) => [...previous, failure]);
      if (chatId) await saveEntry(failure);

    } finally {

      sendingRef.current = false;

      setLoading(false);

    }

  };

  const sendMessage = (event: FormEvent<HTMLFormElement>) => {

    event.preventDefault();

    routeOriginalRef.current = message.trim();

    routeSelectionRef.current = {};

    void submitChatMessage(message);

  };

  // Verified location choices are sent as structured route data.

  // Never echo technical prompts or re-geocode selected coordinates.

  const selectLocation = (candidate: LocationCandidate, messageIndex: number) => {

    if (sendingRef.current || messageIndex !== messages.length - 1) return;

    const selectedMessage = messages[messageIndex];

    const role = selectedMessage.location_role === "destination" ? "destination" : "pickup";

    const original = routeOriginalRef.current || [...messages]

      .find((item) => item.role === "user")?.text || "";

    const destinationName = original.match(/\bto\s+(.+?)(?:[.!?]|$)/i)?.[1]?.trim();

    const current = routeSelectionRef.current;

    const next: RouteSelection = {

      ...current,

      original_request: original,

      ...(role === "pickup" ? { pickup: candidate } : { destination: candidate }),

      destination_name: current.destination_name || destinationName,

    };

    routeSelectionRef.current = next;

    // Do not send duplicate long messages to the assistant.

    const shortLabel = compactLocationName(candidate.name);

    void submitChatMessage(`Selected ${role}: ${shortLabel}`, next, `📍 ${shortLabel}`);

  };

  // =========================================================

  // PROVIDER LOGIN VIEW

  // =========================================================

  if (currentView === "hotelPortal") {
    return <HotelPortal onBack={() => setCurrentView("chat")} />;
  }

  if (currentView === "providerLogin") {

    return (

      <div

        className="app"

        style={{

          backgroundImage: `linear-gradient(

            rgba(4, 47, 46, 0.25),

            rgba(4, 47, 46, 0.25)

          ), url(${hotelBackground})`,

        }}

      >

        <div className="chat-container">

          <ProviderLogin

            onBack={() => setCurrentView("chat")}

            onLoginSuccess={() => {

              setCurrentView("providerDashboard");

            }}

          />

        </div>

      </div>

    );

  }

  // =========================================================

  // PROVIDER DASHBOARD VIEW

  // =========================================================

  if (currentView === "providerDashboard") {

    return (

      <div

        className="app"

        style={{

          backgroundImage: `linear-gradient(

            rgba(4, 47, 46, 0.25),

            rgba(4, 47, 46, 0.25)

          ), url(${hotelBackground})`,

        }}

      >

        <div className="chat-container">

          <ProviderDashboard

            onLogout={() => {

              setCurrentView("providerLogin");

            }}

          />

        </div>

      </div>

    );

  }

  // =========================================================

  // PROVIDER REGISTRATION VIEW

  // =========================================================

  if (currentView === "provider") {

    return (

      <div

        className="app"

        style={{

          backgroundImage: `linear-gradient(

            rgba(4, 47, 46, 0.25),

            rgba(4, 47, 46, 0.25)

          ), url(${hotelBackground})`,

        }}

      >

        <div className="chat-container">

          <button

            type="button"

            className="clear-button"

            onClick={() => setCurrentView("chat")}

          >

            ← Back to Assistant

          </button>

          <ProviderRegistration />

        </div>

      </div>

    );

  }

  // =========================================================

  // ADMIN LOGIN VIEW

  // =========================================================

  if (currentView === "adminLogin") {

    return (

      <div

        className="app"

        style={{

          backgroundImage: `linear-gradient(

            rgba(4, 47, 46, 0.25),

            rgba(4, 47, 46, 0.25)

          ), url(${hotelBackground})`,

        }}

      >

        <div className="chat-container">

          <AdminLogin

            onBack={() => setCurrentView("chat")}

            onLoginSuccess={() => {

              setCurrentView("admin");

            }}

          />

        </div>

      </div>

    );

  }

  // =========================================================

  // ADMIN PROVIDER MANAGEMENT VIEW

  // =========================================================

  if (currentView === "admin") {

    return (

      <div

        className="app"

        style={{

          backgroundImage: `linear-gradient(

            rgba(4, 47, 46, 0.25),

            rgba(4, 47, 46, 0.25)

          ), url(${hotelBackground})`,

        }}

      >

        <div className="chat-container">

          <button

            type="button"

            className="clear-button"

            onClick={() => {

              sessionStorage.removeItem(

                "admin_access_token"

              );

              setCurrentView("adminLogin");

            }}

          >

            Logout Admin

          </button>

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "18px 0" }}>
            <button
              type="button"
              onClick={() => setAdminTab("hotels")}
              aria-pressed={adminTab === "hotels"}
              style={{
                padding: "11px 18px", borderRadius: 9,
                border: "1px solid #16745f",
                background: adminTab === "hotels" ? "#16745f" : "#ffffff",
                color: adminTab === "hotels" ? "#ffffff" : "#16745f",
                fontWeight: 600, cursor: "pointer"
              }}
            >
              Hotel Management
            </button>
            <button
              type="button"
              onClick={() => setAdminTab("providers")}
              aria-pressed={adminTab === "providers"}
              style={{
                padding: "11px 18px", borderRadius: 9,
                border: "1px solid #16745f",
                background: adminTab === "providers" ? "#16745f" : "#ffffff",
                color: adminTab === "providers" ? "#ffffff" : "#16745f",
                fontWeight: 600, cursor: "pointer"
              }}
            >
              Transport Providers
            </button>
            <button type="button" onClick={() => setAdminTab("hotelStaff")}
              aria-pressed={adminTab === "hotelStaff"}
              style={{ padding: "11px 18px", borderRadius: 9, border: "1px solid #16745f",
                background: adminTab === "hotelStaff" ? "#16745f" : "#ffffff",
                color: adminTab === "hotelStaff" ? "#ffffff" : "#16745f", fontWeight: 600, cursor: "pointer" }}>
              Hotel Staff Accounts
            </button>
            <button type="button" onClick={() => setAdminTab("roomReview")}
              aria-pressed={adminTab === "roomReview"}
              style={{ padding: "11px 18px", borderRadius: 9, border: "1px solid #16745f",
                background: adminTab === "roomReview" ? "#16745f" : "#ffffff",
                color: adminTab === "roomReview" ? "#ffffff" : "#16745f", fontWeight: 600, cursor: "pointer" }}>
              Room Setup Review
            </button>
          </div>
          {adminTab === "hotels" ? (
            <div className="admin-hotel-scope">
              <AdminHotelManagement />
            </div>
          ) : adminTab === "hotelStaff" ? <AdminHotelStaff /> : adminTab === "roomReview" ? <AdminRoomReview /> : <AdminProviderApproval />}

        </div>

      </div>

    );

  }

  // =========================================================

  // MAIN CHAT VIEW

  // =========================================================

  return (

    <div

      className="app travel-chat"

    >

      <div className="chat-container">

        {/* =====================================================

            HEADER

        ===================================================== */}

        <header className="chat-header">

          <div className="brand">

            <div className="logo">

              SL

            </div>

            <div>

              <h1>SerendibStay AI</h1>

              <p>

                Hotels and transfers across Sri Lanka

              </p>

            </div>

          </div>

          <div className="header-actions">

            <button

              className="portal-button"

              type="button"

              onClick={() => setPortalOpen(true)}

            >

              Portal

            </button>

            <button className="clear-button" type="button" onClick={() => setHistoryOpen(true)}>
              Chat history
            </button>
            {customerSession && <button className="clear-button" type="button" disabled={loading} onClick={() => {
              storeCustomerSession(null);
              setCustomerSession(null);
              clearChat();
            }}>Sign out</button>}

            <button

              className="clear-button"

              type="button"

              onClick={clearChat}
              disabled={loading}

            >

              New chat

            </button>

          </div>

        </header>

        {historyError && <p className="chat-history-save-error" role="alert">{historyError}</p>}
        {historyOpen && <div className="chat-history-layout">
          <div className="chat-history-scrim" aria-hidden="true" />
          <ChatHistory<Message>
            session={customerSession}
            activeId={savedChatId}
            loadingChat={loading}
            accountLink={accountLink}
            onLinkComplete={() => {
              setAccountLink(null);
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
            }}
            onSession={(session) => {
              const pending = pendingCustomerMessage.current;
              storeCustomerSession(session);
              setCustomerSession(session);
              clearChat();
              if (session && pending) {
                setHistoryOpen(false);
                void submitChatMessage(pending, undefined, undefined, session);
              }
            }}
            onOpen={(id, stored) => {
              clearChat();
              setSavedChatId(id);
              setMessages(stored);
              setHistoryOpen(false);
            }}
            onNew={() => { clearChat(); setHistoryOpen(false); }}
            onDelete={(id) => { if (id === savedChatId) clearChat(); }}
            onClose={() => setHistoryOpen(false)}
          />
        </div>}

        <PayHereReturn />
        {bookingPaymentLink && <BookingPaymentCard token={bookingPaymentLink} openCheckoutByDefault />}
        {payHereOpen && <PayHereCheckout onClose={() => setPayHereOpen(false)} />}

        {/* =====================================================

            CHAT MESSAGES

        ===================================================== */}

        <main ref={messageList} className={`messages${isNewConversation && !bookingPaymentLink && !payHereOpen ? " travel-welcome-background" : ""}`} aria-label="Travel chat">

          {isNewConversation && !bookingPaymentLink && !payHereOpen && (
            <section className="travel-welcome" aria-labelledby="travel-welcome-title">
              <div className="travel-welcome-image" style={{ "--travel-hero-photo": `url(${hotelBackground})` } as React.CSSProperties}>
                <div>
                  <h2 id="travel-welcome-title">Plan your stay in Sri Lanka</h2>
                  <p>Find hotels, check room availability and arrange private transport between places in Sri Lanka.</p>
                </div>
              </div>
              <div className="travel-welcome-actions">
                {[
                  ["Find a hotel", "Browse stays by destination", "Help me find a hotel in Sri Lanka."],
                  ["Check rooms & book", "Compare available rooms and nightly rates", "Help me check room availability and book a hotel in Sri Lanka."],
                  ["Find transport", "Private cars and vans between towns, hotels and airports", TRANSPORT_START],
                ].map(([label, description, prompt]) => (
                  <button key={label} type="button" onClick={() => handleQuickAction(prompt)}>
                    <span><strong>{label}</strong><small>{description}</small></span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {messages.map((item, index) => (
            index === 0 && item.role === "assistant" && item.text.startsWith("Hello! I'm your SerendibStay AI Assistant.")
            ? null :

            item.role === "assistant" && item.transport_route && !item.transport_draft ? (

              <div key={index} className="message-row assistant-row route-result-row">

                <RouteResultCard route={item.transport_route} />

              </div>

            ) : item.role === "assistant" && !!item.hotels?.length && !item.location_candidates?.length ? (
              <div key={index} className="message-row assistant-row hotel-search-row">
                {(item.show_hotel_reply || item.booking_payment_token) && (
                  <div className="message assistant">
                    <div className="ai-response-content">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.text}</ReactMarkdown>
                    </div>
                    {item.booking_payment_token && <BookingPaymentCard token={item.booking_payment_token} />}
                  </div>
                )}
                <HotelSearchResults key={renderedChatVersion} hotels={item.hotels} highlightedHotelId={item.highlightedHotelId} stay={item.hotel_stay} shortlist={item.room_shortlist}
                  accessToken={customerSession?.access_token}
                  onBooked={(receipt, hotel) => void addBookingReceipt({
                    role: "assistant",
                    text: `Hotel booking request #${receipt.id} submitted for ${hotel.name}. Awaiting hotel approval.`,
                    booking_payment_token: receipt.payment_token ?? undefined,
                    hotel_pickup_prompt: `I need a ride to ${hotel.name}${hotel.district ? `, ${hotel.district}` : ""} for check-in on ${receipt.check_in}. Please ask for the missing trip details.`,
                  }, renderedChatVersion)}
                  onRouteRequest={(request) => handleHotelRouteRequest(request, index)} />
                {routeOwnerIndex === index && hotelRouteLoading && <p role="status">Calculating driving route...</p>}
                {routeOwnerIndex === index && hotelRouteError && <p role="alert">{hotelRouteError}</p>}
                {routeOwnerIndex === index && hotelRoute && <RouteResultCard route={hotelRoute} />}
              </div>
            ) : (

            <div

              key={index}
              id={`travel-message-${index}`}

              className={`message-row ${

                item.role === "user"

                  ? "user-row"

                  : "assistant-row"

              }`}

            >

              <div className={`message ${item.role}`} style={item.location_candidates?.length ? {maxWidth: "min(480px, 100%)", width: "100%", boxSizing: "border-box"} : undefined}>

                {item.role === "assistant" ? (

                  <>

                    <div className="ai-response-content">

                      <ReactMarkdown remarkPlugins={[remarkGfm]}>

                        {item.location_candidates?.length

                          ? (item.location_role === "destination" ? "📍 **Choose your destination**" : "📍 **Choose your pickup**")

                          : item.text}

                      </ReactMarkdown>

                    </div>

                    {index === messages.length - 1 && showDestinationOptions && (
                      <div className="travel-destination-options" aria-label="Suggested hotel destinations">
                        {["Colombo", "Kandy", "Galle", "Nuwara Eliya"].map((destination) => (
                          <button type="button" key={destination} onClick={() => {
                            void submitChatMessage(`Find hotels in ${destination}`);
                          }}>
                            {destination} <span aria-hidden="true">↗</span>
                          </button>
                        ))}
                        <button type="button" onClick={() => void submitChatMessage("Browse all hotels")}>Browse all hotels</button>
                      </div>
                    )}

                    {!!item.transport_providers?.length && (
                      <ul className="chat-provider-results" aria-label="Transport providers">
                        {item.transport_providers.map((provider) => (
                          <li key={provider.id}>
                            <strong>{provider.provider_name}</strong>
                            {(provider.vehicle_type || provider.passenger_capacity) && (
                              <span>{[provider.vehicle_type, provider.passenger_capacity && `${provider.passenger_capacity} seats`].filter(Boolean).join(" · ")}</span>
                            )}
                            {provider.requestable && (
                              <button type="button" disabled={loading} onClick={() => setMessages((previous) => [...previous, {
                                role: "assistant",
                                text: `Enter your trip details for ${provider.provider_name}.`,
                                transport_draft: {
                                  request_key: crypto.randomUUID(), provider_id: provider.id,
                                  pickup_location: "", destination: "", pickup_date: "", pickup_time: "",
                                  passengers: 1, customer_name: "", customer_email: "", customer_phone: "",
                                },
                              }])}>Request this ride</button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    {item.booking_payment_token && <BookingPaymentCard token={item.booking_payment_token} />}
                    {item.hotel_pickup_prompt && <button type="button" disabled={loading}
                      onClick={() => handleQuickAction(item.hotel_pickup_prompt!)}>Arrange a ride to this hotel</button>}
                    {item.transport_draft && index === messages.length - 1 && !loading && (
                      <>
                        <ChatTransportRequest key={item.transport_draft.request_key} draft={item.transport_draft}
                          routePreview={item.transport_route && <RouteResultCard route={item.transport_route} readOnly />}
                          onSubmitted={(receipt) => void addBookingReceipt({
                          role: "assistant",
                          text: `Transport request #${receipt.request_id} submitted to ${receipt.provider_name}.`,
                          transport_receipt: receipt,
                        }, renderedChatVersion)} />
                      </>
                    )}
                    {item.transport_receipt && <ChatTransportStatus receipt={item.transport_receipt} />}

                    {item.location_candidates && item.location_candidates.length > 0 && (

                      <div style={{display: "grid", gap: "7px", marginTop: "10px"}}>

                        {index === messages.length - 1 ? (

                          item.location_candidates.map((candidate, candidateIndex) => (

                            <button

                              key={`${index}-${candidateIndex}-${candidate.latitude}-${candidate.longitude}`}

                              type="button"

                              disabled={loading}

                              onClick={() => selectLocation(candidate, index)}

                              title={candidate.name}

                              style={{textAlign: "left", padding: "9px 12px", border: "1px solid #9ac7c0", borderRadius: "9px", background: "#f3faf8", color: "#153e3b", cursor: loading ? "wait" : "pointer", fontSize: "0.88rem", lineHeight: 1.35}}

                            >

                              <span style={{marginRight: "8px"}}>📍</span>{compactLocationName(candidate.name)}

                            </button>

                          ))

                        ) : (

                          <span style={{fontSize: "0.82rem", opacity: 0.7}}>Selection completed</span>

                        )}

                      </div>

                    )}

                  </>

                ) : item.text}

              </div>


            </div>
            )

          ))}

          {/* Typing animation */}

          {loading && (

            <div className="message-row assistant-row">

              <div className="message assistant typing-indicator" role="status" aria-label="SerendibStay is preparing a reply">

                <span></span>

                <span></span>

                <span></span>

              </div>

            </div>

          )}

        </main>

        {/* =====================================================

            CHAT INPUT

        ===================================================== */}

        <form

          className="chat-form"

          onSubmit={sendMessage}

        >

          <div className="chat-shortcuts" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setShortcutsOpen(false);
          }} onKeyDown={(event) => {
            if (event.key === "Escape" && shortcutsOpen) {
              event.preventDefault();
              setShortcutsOpen(false);
              shortcutsToggle.current?.focus();
            }
          }}>
            <button ref={shortcutsToggle} className="chat-shortcuts-toggle" type="button"
              aria-label="Chat shortcuts" aria-expanded={shortcutsOpen} aria-controls="chat-shortcut-actions"
              disabled={loading} onClick={() => setShortcutsOpen((open) => !open)}>
              <span aria-hidden="true">{shortcutsOpen ? "×" : "+"}</span>
            </button>
            <div id="chat-shortcut-actions" className="chat-shortcut-actions" hidden={!shortcutsOpen}>
              <button type="button" onClick={() => handleQuickAction("Help me search for hotels in Sri Lanka.")}>Search Hotels</button>
              <button type="button" onClick={() => handleQuickAction(TRANSPORT_START)}>Find transport</button>
            </div>
          </div>

          <input
            ref={composerInput}

            type="text"

            value={message}

            onChange={(event) =>

              setMessage(event.target.value)

            }

            aria-label="Message SerendibStay"
            placeholder="Ask for a hotel or transport between any two places in Sri Lanka…"

            disabled={loading}

          />

          <button

            type="submit"

            disabled={

              loading || !message.trim()

            }

          >

            Send

          </button>

        </form>

        {/* =====================================================

            ACCESS PORTAL OVERLAY + RIGHT SIDE DRAWER

        ===================================================== */}

        {portalOpen && (

          <>

            {/* Dark background overlay */}

            <div

              className="portal-overlay"

              onClick={() => setPortalOpen(false)}

            />

            {/* Portal Drawer */}

            <aside className="portal-drawer">

              {/* Drawer Header */}

              <div className="portal-drawer-header">

                <div>

                  <span className="portal-label">

                    SERENDIBSTAY AI

                  </span>

                  <h2>

                    Access Portal

                  </h2>

                  <p>

                    Select the portal you want to access.

                  </p>

                </div>

                <button

                  type="button"

                  className="portal-close-button"

                  onClick={() =>

                    setPortalOpen(false)

                  }

                  aria-label="Close portal"

                >

                  ×

                </button>

              </div>

              {/* =================================================

                  TRANSPORT PROVIDER SECTION

              ================================================= */}

              <div className="portal-section">

                <div className="portal-section-icon">

                  🚐

                </div>

                <div className="portal-section-content">

                  <span className="portal-section-label">

                    PROVIDER PORTAL

                  </span>

                  <h3>

                    Transport Provider

                  </h3>

                  <p>

                    Register your transport service or

                    securely access your provider dashboard

                    to manage customer transport requests.

                  </p>

                  <div className="portal-section-actions">

                    <button

                      type="button"

                      className="portal-primary-action"

                      onClick={() => {

                        setPortalOpen(false);

                        setCurrentView("provider");

                      }}

                    >

                      Register as Provider

                    </button>

                    <button

                      type="button"

                      className="portal-secondary-action"

                      onClick={() => {

                        setPortalOpen(false);

                        setCurrentView(

                          "providerLogin"

                        );

                      }}

                    >

                      Provider Login

                    </button>

                  </div>

                </div>

              </div>

              <div className="portal-divider" />

              {/* =================================================

                  HOTEL AND ADMINISTRATION SECTIONS

              ================================================= */}

              <div className="portal-section">
                <div className="portal-section-content">
                  <h3>Hotel Portal</h3>
                  <div className="portal-section-actions">
                    <button type="button" className="portal-primary-action" onClick={() => {
                      setPortalOpen(false);
                      clearHotelStaffSession();
                      setCurrentView("hotelPortal");
                    }}>Hotel Login</button>
                  </div>
                </div>
              </div>

              <div className="portal-divider" />

              <div className="portal-section">

                <div className="portal-section-icon">

                  🛡️

                </div>

                <div className="portal-section-content">

                  <span className="portal-section-label">

                    ADMINISTRATION

                  </span>

                  <h3>

                    Admin Portal

                  </h3>

                  <p>

                    Secure administrative access for

                    managing transport provider registrations

                    and approvals.

                  </p>

                  <div className="portal-section-actions">

                    <button

                      type="button"

                      className="portal-admin-action"

                      onClick={() => {

                        setPortalOpen(false);

                        setCurrentView(

                          "adminLogin"

                        );

                      }}

                    >

                      Admin Login

                    </button>

                  </div>

                </div>

              </div>

              {/* =================================================

                  PORTAL FOOTER

              ================================================= */}

              <div className="portal-drawer-footer">
                <button type="button" className="portal-admin-action" onClick={() => {
                  setPortalOpen(false);
                  setPayHereOpen(true);
                }}>PayHere Sandbox</button>

                <span>

                  Secure Access Portal

                </span>

                <p>

                  SerendibStay AI • Sri Lanka

                </p>

              </div>

            </aside>

          </>

        )}

      </div>

    </div>

  );

}

export default App;
