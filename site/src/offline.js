export function workOffline() {
  if (!import.meta.env.PROD || !navigator.serviceWorker) return;
  navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("This page won't open offline.", err));
}

export function keepDownloads() {
  if (matchMedia("(display-mode: standalone)").matches) navigator.storage?.persist?.().catch(() => {});
}
