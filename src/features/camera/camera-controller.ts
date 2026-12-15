export const requests = {
  "720p · 60 fps": { width: 1280, height: 720, frameRate: 60 },
  "720p · 30 fps": { width: 1280, height: 720, frameRate: 30 },
  "1080p · 30 fps": { width: 1920, height: 1080, frameRate: 30 },
};
export type RequestMode = keyof typeof requests;

export type CameraState = {
  status: "inactive" | "requesting" | "active" | "permission-denied" | "unavailable" | "error";
  message: string;
  stream: MediaStream | null;
  devices: { deviceId: string; label: string }[];
  selectedDeviceId: string;
  settings: MediaTrackSettings | null;
  muted: boolean;
};

export const initialCameraState: CameraState = {
  status: "inactive",
  message: "Camera is off.",
  stream: null,
  devices: [],
  selectedDeviceId: "",
  settings: null,
  muted: false,
};

function stopTracks(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop());
}

function acquisitionError(error: unknown): Pick<CameraState, "status" | "message"> {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return { status: "permission-denied", message: "Camera access denied. Allow camera access in your browser, then retry." };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return { status: "unavailable", message: "No matching camera found. Connect a camera or choose another device." };
    case "OverconstrainedError":
      return { status: "unavailable", message: "This camera is unavailable with the requested settings. Choose another camera or retry." };
    case "NotReadableError":
    case "TrackStartError":
      return { status: "error", message: "Camera could not start. Close other apps using it, then retry." };
    case "AbortError":
      return { status: "error", message: "Camera startup was interrupted. Please retry." };
    default:
      return { status: "error", message: "Camera could not start. Check the device and retry." };
  }
}

export function createCameraController(
  mediaDevices: MediaDevices | undefined,
  secureContext: boolean,
  onChange: (state: CameraState) => void,
) {
  let state = initialCameraState;
  let generation = 0;
  let enumeration = 0;
  let disposed = false;
  let acquiring = false;
  let pending: { generation: number; deviceId: string; mode: RequestMode } | null = null;
  let detachTrackListeners = () => {};

  function publish(update: Partial<CameraState>) {
    state = { ...state, ...update };
    if (!disposed) onChange(state);
  }

  function release() {
    detachTrackListeners();
    detachTrackListeners = () => {};
    if (state.stream) stopTracks(state.stream);
  }

  function stop(message = "Camera is off.") {
    generation += 1;
    pending = null;
    release();
    publish({ status: "inactive", message, stream: null, settings: null, muted: false });
  }

  async function refreshDevices() {
    if (!mediaDevices?.enumerateDevices || disposed) return;
    const request = ++enumeration;
    const currentGeneration = generation;
    try {
      const devices = await mediaDevices.enumerateDevices();
      if (disposed || request !== enumeration || currentGeneration !== generation) return;
      publish({ devices: devices.filter((device) => device.kind === "videoinput" && device.deviceId).map((device, index) => ({
        deviceId: device.deviceId,
        label: device.label || `Camera ${index + 1}`,
      })) });
    } catch {
      if (!disposed && request === enumeration && currentGeneration === generation) {
        publish({ devices: [] });
      }
    }
  }

  function failPreview(stream: MediaStream) {
    if (disposed || state.stream !== stream) return;
    stop();
    publish({ status: "error", message: "Camera preview could not play. Please retry." });
  }

  function attach(stream: MediaStream, deviceId: string) {
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === "ended") {
      stopTracks(stream);
      publish({ status: "unavailable", message: "The camera stopped before it could start. Please retry." });
      return;
    }
    const ended = () => {
      if (state.stream !== stream || disposed) return;
      stop();
      publish({ status: "unavailable", message: "Camera disconnected or access was revoked. Reconnect it and retry." });
      void refreshDevices();
    };
    const muted = () => {
      if (state.stream !== stream || disposed) return;
      publish({ muted: track.muted, message: track.muted ? "Camera active; video is temporarily unavailable." : "Camera active." });
    };
    track.addEventListener("ended", ended);
    track.addEventListener("mute", muted);
    track.addEventListener("unmute", muted);
    detachTrackListeners = () => {
      track.removeEventListener("ended", ended);
      track.removeEventListener("mute", muted);
      track.removeEventListener("unmute", muted);
    };
    const settings = track.getSettings();
    publish({
      status: "active",
      message: track.muted ? "Camera active; video is temporarily unavailable." : "Camera active.",
      stream,
      settings,
      selectedDeviceId: settings.deviceId || deviceId,
      muted: track.muted,
    });
    void refreshDevices();
  }

  async function acquire() {
    if (acquiring || !mediaDevices) return;
    acquiring = true;
    try {
      while (pending && !disposed) {
        const request = pending;
        pending = null;
        let stream: MediaStream | null = null;
        try {
          const device = request.deviceId ? { deviceId: { exact: request.deviceId } } : {};
          try {
            stream = await mediaDevices.getUserMedia({ audio: false, video: {
              ...device,
              width: { ideal: requests[request.mode].width },
              height: { ideal: requests[request.mode].height },
              frameRate: { ideal: requests[request.mode].frameRate },
            } });
          } catch (error) {
            if (!(error instanceof Error) || error.name !== "OverconstrainedError" || disposed || request.generation !== generation) throw error;
            stream = await mediaDevices.getUserMedia({ audio: false, video: request.deviceId ? device : true });
          }
          if (disposed || request.generation !== generation) {
            stopTracks(stream);
          } else {
            attach(stream, request.deviceId);
          }
        } catch (error) {
          if (stream) stopTracks(stream);
          if (!disposed && request.generation === generation) {
            release();
            publish({ ...acquisitionError(error), stream: null, settings: null, muted: false });
          }
        }
      }
    } finally {
      acquiring = false;
    }
  }

  function start(deviceId = state.selectedDeviceId, mode: RequestMode = "720p · 60 fps") {
    if (disposed || ((state.status === "requesting" || state.status === "active") && deviceId === state.selectedDeviceId)) return;
    stop();
    if (!secureContext || !mediaDevices?.getUserMedia) {
      publish({ status: "unavailable", message: !secureContext
        ? "Camera access requires HTTPS or localhost."
        : "Camera access is not supported in this browser." });
      return;
    }
    pending = { generation, deviceId, mode };
    publish({ status: "requesting", message: "Requesting camera access…", selectedDeviceId: deviceId });
    void acquire();
  }

  const deviceChange = () => {
    if (state.status === "active" || state.devices.length > 0) void refreshDevices();
  };
  mediaDevices?.addEventListener?.("devicechange", deviceChange);
  onChange(state);

  return {
    start,
    stop,
    failPreview,
    dispose() {
      disposed = true;
      stop();
      mediaDevices?.removeEventListener?.("devicechange", deviceChange);
    },
  };
}
