import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Alert, Portal, Snackbar, type AlertColor } from "@mui/material";

type ToastMessage = { severity: AlertColor; text: string };
type ToastEntry = ToastMessage & { id: number };
const ToastContext = createContext<((message: ToastMessage) => void) | null>(null);

export function useToast() {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error("useToast requires ToastProvider");
  return notify;
}

// One viewport-level host for the authenticated workspace. Portaling to the
// document body keeps notices outside scroll containers and dialog layout.
export function ToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const [queue, setQueue] = useState<ToastEntry[]>([]);
  const notify = useCallback((message: ToastMessage) => {
    if (!message.text.trim()) return;
    const entry = { ...message, id: ++nextId.current };
    setQueue(current => [...current, entry]);
  }, []);
  const current = queue[0];
  const dismiss = (id: number) => setQueue(items => items.filter(item => item.id !== id));
  return <ToastContext.Provider value={notify}>
    {children}
    <Portal>
      {current && <Snackbar key={current.id} open
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        autoHideDuration={current.severity === "error" ? 8000 : 5000}
        onClose={(_, reason) => { if (reason !== "clickaway") dismiss(current.id); }}
        sx={{ position: "fixed", zIndex: theme => theme.zIndex.snackbar,
          top: { xs: "calc(12px + env(safe-area-inset-top, 0px))", md: 24 },
          bottom: "auto",
          left: { xs: "max(12px, env(safe-area-inset-left, 0px))", md: "auto" },
          right: { xs: "max(12px, env(safe-area-inset-right, 0px))", md: 24 },
          maxWidth: { md: 440 } }}>
        <Alert severity={current.severity} variant="filled" onClose={() => dismiss(current.id)}
          sx={{ width: "100%", minWidth: 0, boxShadow: 4, "& .MuiAlert-message": { overflowWrap: "anywhere", minWidth: 0 } }}>
          {current.text}
        </Alert>
      </Snackbar>}
    </Portal>
  </ToastContext.Provider>;
}
