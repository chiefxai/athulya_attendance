import { useEffect, useState } from "react";

/** Shown only while the initial session check is in flight. No artificial delay. */
export function StartupLoading() {
  const [takingLonger, setTakingLonger] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setTakingLonger(true), 8000);
    return () => window.clearTimeout(timer);
  }, []);

  return <div className="startup-shell" role="status" aria-live="polite" aria-atomic="true">
    <div className="startup-content">
      <div className="startup-mark" aria-hidden="true"><span>A</span></div>
      <div className="startup-brand">ATHULYA AI</div>
      <div className="startup-subtitle">Workforce intelligence</div>
      <div className="startup-track" aria-hidden="true"><span /></div>
      <div className="startup-message">{takingLonger ? "Still connecting to your workspace…" : "Getting your workspace ready…"}</div>
    </div>
  </div>;
}
