import { useEffect } from "react";
import { APILoadingStatus, useApiLoadingStatus } from "@vis.gl/react-google-maps";

export default function GoogleMapAvailability({
  tilesLoaded,
  onUnavailable,
}: {
  tilesLoaded: boolean;
  onUnavailable: () => void;
}) {
  const status = useApiLoadingStatus();

  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE || status === APILoadingStatus.FAILED) {
      onUnavailable();
    }
  }, [status, onUnavailable]);

  useEffect(() => {
    if (tilesLoaded) return;
    const timeout = window.setTimeout(onUnavailable, 12000);
    return () => window.clearTimeout(timeout);
  }, [tilesLoaded, onUnavailable]);

  return null;
}
