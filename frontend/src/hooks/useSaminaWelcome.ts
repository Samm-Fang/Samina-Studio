import { useEffect, useRef, useState } from "react";
import { electronAPI } from "../integrations/electron";

export const SAMINA_WELCOME_KEY = "samina-welcome-seen";

export function claimBrowserWelcome(storage: Pick<Storage, "getItem" | "setItem">): boolean {
  try {
    if (storage.getItem(SAMINA_WELCOME_KEY) !== null) return false;
    storage.setItem(SAMINA_WELCOME_KEY, "1");
    return true;
  } catch {
    // Do not repeatedly show a first-run surface when it cannot be remembered.
    return false;
  }
}

export function useSaminaWelcome(enabled: boolean) {
  const claim = useRef<Promise<boolean> | null>(null);
  const applied = useRef(false);
  const [state, setState] = useState<"waiting" | "shown" | "done">("waiting");

  useEffect(() => {
    if (!enabled || applied.current) return;
    let active = true;
    claim.current ??= Promise.resolve().then(() => {
      if (electronAPI?.claimWelcomePoster) return electronAPI.claimWelcomePoster();
      return claimBrowserWelcome(window.localStorage);
    }).catch(() => false);
    void claim.current.then((show) => {
      if (active && !applied.current) {
        applied.current = true;
        setState(show ? "shown" : "done");
      }
    });
    return () => { active = false; };
  }, [enabled]);

  return { visible: state === "shown", settled: state !== "waiting", close: () => setState("done") };
}
