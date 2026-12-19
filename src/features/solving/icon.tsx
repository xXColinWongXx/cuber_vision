const paths = {
  camera: "M4 6h10q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V8q0-2 2-2ZM16 10l6-4v12l-6-4",
  keyboard: "M2 5h20v14H2zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8",
  settings: "M10 3l.5-1h3L15 5l2 .8 3-.6 1.6 2.7-2 2.4v3.4l2 2.4-1.6 2.7-3-.6-2 .8-1.5 3h-3L9 19l-2-.8-3 .6-1.6-2.7 2-2.4v-3.4l-2-2.4L4 5.2l3 .6L9 5zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  help: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2M12 17h.01",
  reset: "M3 4v6h6M3 10a9 9 0 1 1 2 8",
  history: "M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  cube: "M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10",
  previous: "M19 12H5m6-6-6 6 6 6",
  next: "M5 12h14m-6-6 6 6-6 6",
  shuffle: "M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3.5-1.5 5-3.5M14 9c1-2 2.5-3 4-3h3m-3-3 3 3-3 3",
  mirror: "M12 2v20M8 5 2 18h6zM16 5l6 13h-6z",
  flip: "M2 12h20M5 8l13-6v6zM5 16l13 6v-6z",
  hands: "M6 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v9c0 9-9 9-12 4l-4-6c-1-2 1-3 2.5-1L7 15",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  close: "M6 6l12 12M6 18 18 6",
  power: "M12 2v10M7 5a9 9 0 1 0 10 0",
  check: "M4 12l5 5L20 6",
  edit: "M4 16 16 4l4 4L8 20H4zM14 6l4 4",
  lock: "M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4M12 14v3",
  timer: "M9 2h6M12 2v3m6 2 2-2M20 13a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 9v4l3 2",
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
