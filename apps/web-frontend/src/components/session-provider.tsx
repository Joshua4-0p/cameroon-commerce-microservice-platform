"use client";

import type { AuthUser } from "@repo/contracts";
import { useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useRef, useState } from "react";
import { refreshSession } from "@/lib/api";
import type { Session } from "@/lib/session";

interface SessionState extends Session {
  /** The client refresh failed without signing out (503, timeout, network: the cookies stay): SessionPending offers Retry. */
  refreshFailed?: boolean;
  retryRefresh?: () => void;
}

const SessionContext = createContext<SessionState>({ user: null, canRefresh: false });

/** Holds the user read on the server (lib/session.ts); refreshes an expired access token once, then re-renders. */
export function SessionProvider({ session, children }: { session: Session; children: React.ReactNode }) {
  const router = useRouter();
  const tried = useRef(false);
  const [failed, setFailed] = useState(false);
  if (failed && session.user) setFailed(false); // signed in again (another tab, a later refresh): forget the failure
  const refresh = useCallback(() => {
    tried.current = true;
    void refreshSession().then((ok) => {
      // A refused refresh clears the cookies, so the re-render goes to sign-in. Any other failure keeps them and the
      // server answers "pending" again: without this flag the page would wait forever (§11.5).
      setFailed(!ok);
      router.refresh();
    });
  }, [router]);
  useEffect(() => {
    if (session.user) tried.current = false;
    if (session.user || session.unavailable || !session.canRefresh || tried.current) return;
    refresh();
  }, [session, refresh]);
  const retryRefresh = useCallback(() => {
    setFailed(false);
    refresh();
  }, [refresh]);
  return <SessionContext value={{ ...session, refreshFailed: failed && session.canRefresh && !session.user, retryRefresh }}>{children}</SessionContext>;
}

export const useSession = () => use(SessionContext);
export const useUser = (): AuthUser | null => use(SessionContext).user;
