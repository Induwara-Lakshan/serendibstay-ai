import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";

const api = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");

export type TransportDraft = {
  request_key: string;
  provider_id: number;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  pickup_location: string;
  destination: string;
  pickup_date: string;
  pickup_time: string;
  passengers: number;
};

export type TransportReceipt = {
  request_id: number;
  tracking_token: string;
  provider_name: string;
  pickup_location: string;
  destination: string;
  pickup_date: string;
  pickup_time: string;
  status: string;
};

async function request<T>(path: string, body?: unknown, key?: string): Promise<T> {
  const response = await fetch(`${api}/transport${path}`, body ? {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: JSON.stringify(body),
  } : undefined);
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === "string" ? result.detail :
    result.detail?.[0]?.msg || "Unable to process this transport request.");
  return result;
}

export function ChatTransportRequest({ draft, onSubmitted, routePreview }: {
  draft: TransportDraft;
  onSubmitted: (receipt: TransportReceipt) => void;
  routePreview?: ReactNode;
}) {
  const [provider, setProvider] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [routeEdited, setRouteEdited] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    request<{ provider_name: string }>(`/providers/${draft.provider_id}`)
      .then((result) => { if (active) setProvider(result.provider_name); })
      .catch(() => { if (active) setError("Unable to verify the selected provider. Search for a provider again."); });
    return () => { active = false; };
  }, [draft.provider_id]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || submitted || pending.current) return;
    const values = new FormData(event.currentTarget);
    const details = {
      ...draft,
      customer_name: String(values.get("customer_name")).trim(),
      customer_email: String(values.get("customer_email")).trim(),
      customer_phone: String(values.get("customer_phone")).trim(),
      pickup_location: String(values.get("pickup_location")).trim(),
      destination: String(values.get("destination")).trim(),
      pickup_date: String(values.get("pickup_date")),
      pickup_time: String(values.get("pickup_time")),
      passengers: Number(values.get("passengers")),
    };
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await request<TransportReceipt>("/requests", details, draft.request_key);
      setSubmitted(true);
      onSubmitted(receipt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to submit your request.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="payhere-panel" aria-label="Review transport request">
    <h3>Review your transfer request</h3>
    {!routeEdited && routePreview}
    <p><strong>{provider || "Checking provider…"}</strong></p>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={(event) => void confirm(event)}>
      <fieldset disabled={busy || submitted}>
        <label>Pickup location<input name="pickup_location" placeholder="Airport, hotel or street address" required defaultValue={draft.pickup_location} onChange={() => setRouteEdited(true)} /></label>
        <label>Drop-off location<input name="destination" placeholder="Hotel, town or street address" required defaultValue={draft.destination} onChange={() => setRouteEdited(true)} /></label>
        <label>Pickup date<input name="pickup_date" type="date" required defaultValue={draft.pickup_date} /></label>
        <label>Pickup time (Sri Lanka local time)<input name="pickup_time" type="time" required defaultValue={draft.pickup_time.slice(0, 5)} /></label>
        <label>Passengers<input name="passengers" type="number" min={1} max={100} required defaultValue={draft.passengers} /></label>
        <label>Full name<input name="customer_name" autoComplete="name" required defaultValue={draft.customer_name} /></label>
        <label>Email<input name="customer_email" type="email" autoComplete="email" required defaultValue={draft.customer_email} /></label>
        <label>Phone with country code<input name="customer_phone" type="tel" autoComplete="tel" placeholder="e.g. +44 7700 900123" required defaultValue={draft.customer_phone} /></label>
      </fieldset>
      <button type="submit" disabled={busy || submitted || !provider}>
        {submitted ? "Request submitted" : busy ? "Submitting…" : "Confirm transport request"}
      </button>
    </form>
  </section>;
}

export function ChatTransportStatus({ receipt }: { receipt: TransportReceipt }) {
  const [status, setStatus] = useState(receipt.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const labels: Record<string, string> = { pending: "Awaiting provider approval", accepted: "Accepted by provider", rejected: "Declined by provider" };
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const updated = await request<TransportReceipt>("/requests/status", { token: receipt.tracking_token });
      setStatus(updated.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to refresh the status.");
    } finally {
      setBusy(false);
    }
  }
  return <section className="payhere-panel" aria-label="Transport request status">
    <p><strong>Transport request #{receipt.request_id} · {receipt.provider_name}</strong></p>
    <p>{receipt.pickup_location} → {receipt.destination}</p>
    <p role="status">{labels[status] ?? status}</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={() => void refresh()}>{busy ? "Checking…" : "Refresh status"}</button>
  </section>;
}
