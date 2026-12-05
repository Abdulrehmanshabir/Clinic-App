"use client";

import { useCallback, useEffect, useRef } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import type { AppointmentStatus } from "@/types/database";

export interface RealtimeStatusPayload {
  appointmentId: string;
  status: AppointmentStatus;
  completed_at?: string;
  updated_at?: string;
}

interface UseRealtimeAppointmentsProps {
  clinicDate: string;
  onUpdate: () => void;
  onStatusChange?: (payload: RealtimeStatusPayload) => void;
  onCallBell?: () => void;
  onBreakBell?: () => void;
}

const REALTIME_DEBOUNCE_MS = 500;
const FALLBACK_POLL_INTERVAL_MS = 30000;
const VISIBILITY_REFRESH_STALE_MS = 30000;

export function useRealtimeAppointments({
  clinicDate,
  onUpdate,
  onStatusChange,
  onCallBell,
  onBreakBell,
}: UseRealtimeAppointmentsProps) {
  const onUpdateRef = useRef(onUpdate);
  const onStatusChangeRef = useRef(onStatusChange);
  const onCallBellRef = useRef(onCallBell);
  const onBreakBellRef = useRef(onBreakBell);
  const channelRef = useRef<RealtimeChannel | null>(null);

  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    onCallBellRef.current = onCallBell;
  }, [onCallBell]);

  useEffect(() => {
    onBreakBellRef.current = onBreakBell;
  }, [onBreakBell]);

  useEffect(() => {
    const supabase = createClient();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
    let isSubscribed = false;
    let lastHiddenAt: number | null = null;

    const scheduleUpdate = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        onUpdateRef.current?.();
      }, REALTIME_DEBOUNCE_MS);
    };

    const stopFallbackPolling = () => {
      if (fallbackPollTimer) {
        clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    // Only poll when Realtime WebSocket is disconnected and the tab is visible
    const startFallbackPolling = () => {
      if (fallbackPollTimer || isSubscribed) return;
      fallbackPollTimer = setInterval(() => {
        if (isSubscribed) {
          stopFallbackPolling();
          return;
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          return;
        }
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          return;
        }
        onUpdateRef.current?.();
      }, FALLBACK_POLL_INTERVAL_MS);
    };

    // Subscribe to changes in appointments table for the target date
    const appointmentChannel = supabase
      .channel(`appointments-live-${clinicDate}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "appointments",
        },
        (payload) => {
          if (payload.new && typeof payload.new === "object" && "id" in payload.new) {
            const newRow = payload.new as { id: string; status: AppointmentStatus; updated_at?: string };
            onStatusChangeRef.current?.({
              appointmentId: newRow.id,
              status: newRow.status,
              updated_at: newRow.updated_at,
            });
          }
          scheduleUpdate();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tokens",
        },
        () => {
          scheduleUpdate();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "consultations",
        },
        () => {
          scheduleUpdate();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "clinic_days",
        },
        () => {
          scheduleUpdate();
        }
      )
      .on("broadcast", { event: "status_change" }, ({ payload }) => {
        if (payload?.appointmentId && payload?.status) {
          onStatusChangeRef.current?.(payload as RealtimeStatusPayload);
        }
        scheduleUpdate();
      })
      .on("broadcast", { event: "call_bell" }, () => {
        onCallBellRef.current?.();
      })
      .on("broadcast", { event: "break_bell" }, () => {
        onBreakBellRef.current?.();
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          isSubscribed = true;
          stopFallbackPolling();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          isSubscribed = false;
          startFallbackPolling();
        }
      });

    channelRef.current = appointmentChannel;

    // If initial WebSocket handshake doesn't finish promptly, enable fallback polling
    const initialFallbackTimer = setTimeout(() => {
      if (!isSubscribed) {
        startFallbackPolling();
      }
    }, 10000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        lastHiddenAt = Date.now();
        return;
      }
      if (lastHiddenAt && Date.now() - lastHiddenAt >= VISIBILITY_REFRESH_STALE_MS) {
        scheduleUpdate();
      }
      lastHiddenAt = null;
    };

    const handleOnline = () => {
      scheduleUpdate();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("online", handleOnline);

    return () => {
      clearTimeout(initialFallbackTimer);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      stopFallbackPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("online", handleOnline);
      channelRef.current = null;
      supabase.removeChannel(appointmentChannel);
    };
  }, [clinicDate]);

  const sendCallBell = useCallback((payload: { token?: string; patient?: string }) => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({ type: "broadcast", event: "call_bell", payload });
  }, []);

  const sendBreakBell = useCallback((payload: { breakType?: string; doctorName?: string }) => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({ type: "broadcast", event: "break_bell", payload });
  }, []);

  const sendStatusChange = useCallback((payload: RealtimeStatusPayload) => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({ type: "broadcast", event: "status_change", payload });
  }, []);

  return { sendCallBell, sendBreakBell, sendStatusChange };
}
