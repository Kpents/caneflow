/// <reference types="vite-plugin-pwa/react" />
import { useRegisterSW } from "virtual:pwa-register/react";
import { Button } from "./ui/button";
export function AppUpdate() {
  const {
    needRefresh: [ready],
    updateServiceWorker,
  } = useRegisterSW();
  if (!ready) return null;
  return (
    <aside className="app-update" role="status">
      <b>A new CaneFlow version is ready.</b>
      <p>Save open forms in all CaneFlow tabs before reloading.</p>
      <Button onClick={() => updateServiceWorker(true)}>Reload app</Button>
    </aside>
  );
}
