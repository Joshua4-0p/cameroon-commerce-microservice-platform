"use client";

import type { AuthUser } from "@repo/contracts";
import { useRouter } from "next/navigation";
import { createContext, use, useEffect, useRef } from "react";
import { refreshSession } from "@/lib/api";
import type { Session } from "@/lib/session";

const SessionContext = createContext<Session>({ user: null, canRefresh: false });

/** Holds the user read on the server (lib/session.ts); refreshes an expired access token once, then re-renders. */
export function SessionProvider({ session, children }: { session: Session; children: React.ReactNode }) {
  const router = useRouter();
  const tried = useRef(false);
  useEffect(() => {
    if (session.user) tried.current = false;
    if (session.user || session.unavailable || !session.canRefresh || tried.current) return;
    tried.current = true;
    void refreshSession().then(() => router.refresh());
  }, [session, router]);
  return <SessionContext value={session}>{children}</SessionContext>;
}

export const useSession = () => use(SessionContext);
export const useUser = (): AuthUser | null => use(SessionContext).user;
