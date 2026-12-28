import type { Page } from "@playwright/test";

type CameraTestState = {
  calls: MediaStreamConstraints[];
  stops: number;
  resolve: (index: number) => void;
  end: () => void;
};
export type CameraTestWindow = Window & { cameraTest: CameraTestState };

export async function syntheticCamera(page: Page, options: { error?: string; delayed?: boolean; fallback?: boolean; playbackError?: boolean; width?: number; height?: number; reportedWidth?: number; reportedHeight?: number } = {}) {
  await page.addInitScript((options) => {
    Object.defineProperty(navigator, "mediaDevices", { value: navigator.mediaDevices, configurable: true });
    const calls: MediaStreamConstraints[] = [];
    const pending: (() => void)[] = [];
    let current: MediaStreamTrack | null = null;
    const state: CameraTestState = {
      calls, stops: 0,
      resolve: (index) => pending[index](),
      end: () => current?.dispatchEvent(new Event("ended")),
    };
    (window as unknown as CameraTestWindow).cameraTest = state;
    if (options.fallback) {
      Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", { value: undefined, configurable: true });
    }
    if (options.playbackError) {
      HTMLMediaElement.prototype.play = async () => { throw new DOMException("Playback failed", "NotSupportedError"); };
    }
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: "videoinput", deviceId: "camera-a", label: "Desk camera", groupId: "a", toJSON: () => ({}) },
      { kind: "videoinput", deviceId: "camera-b", label: "Side camera", groupId: "b", toJSON: () => ({}) },
    ];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      calls.push(constraints ?? {});
      if (options.error && calls.length === 1) throw new DOMException("Synthetic camera error", options.error);
      return new Promise<MediaStream>((resolve) => {
        const grant = () => {
          const canvas = document.createElement("canvas");
          canvas.width = options.width ?? 640;
          canvas.height = options.height ?? 480;
          const context = canvas.getContext("2d")!;
          let frame = 0;
          const paint = () => {
            context.fillStyle = frame++ % 2 ? "#216354" : "#596760";
            context.fillRect(0, 0, canvas.width, canvas.height);
          };
          paint();
          const stream = canvas.captureStream(15);
          const track = stream.getVideoTracks()[0];
          current = track;
          const interval = setInterval(paint, 66);
          const originalStop = track.stop.bind(track);
          track.stop = () => { clearInterval(interval); state.stops += 1; originalStop(); };
          const videoConstraints = constraints?.video;
          const selection = typeof videoConstraints === "object" ? videoConstraints.deviceId : undefined;
          const deviceId = typeof selection === "object" && "exact" in selection ? String(selection.exact) : "camera-a";
          track.getSettings = () => ({ width: options.reportedWidth ?? canvas.width, height: options.reportedHeight ?? canvas.height, frameRate: 15, deviceId });
          resolve(stream);
        };
        if (options.delayed) pending.push(grant);
        else grant();
      });
    };
  }, options);
}

