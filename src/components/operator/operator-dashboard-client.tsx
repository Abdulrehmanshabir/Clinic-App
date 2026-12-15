"use client";

import React, { useState } from "react";
import { type ActiveSession, type Appointment, type AppointmentStatus, type ClinicShift, type QueueSummary, type Profile, type Service, type ClinicSettings, type DoctorBreakInfo } from "@/types/database";
import { StatCard } from "@/components/ui/stat-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Modal } from "@/components/ui/modal";
import { ModalCloseButton } from "@/components/ui/modal-close-button";
import { DoctorBreakBanner } from "@/components/doctor/doctor-break-banner";
import { DoctorBreakScreen } from "@/components/doctor/doctor-break-screen";
import { VoiceInputButton } from "@/components/ui/voice-input-button";
import { quickBookToken, bookCallAppointment, checkInCallAppointment, updateAppointmentStatus, startSession, endSession, updateAppointmentPatient } from "@/lib/actions";
import { useToast } from "@/components/ui/toast";
import { useRealtimeAppointments } from "@/hooks/use-realtime-appointments";
import { useRouter } from "next/navigation";
import { ConsultationModal } from "@/components/doctor/consultation-modal";
import {
  Users,
  Clock,
  Stethoscope,
  CheckCircle2,
  Ticket,
  UserX,
  RotateCcw,
  PhoneCall,
  Phone,
  MapPin,
  Calendar,
  Printer,
  Eye,
  ChevronDown,
  Globe,
  Sparkles,
  CheckCheck,
  UserCheck,
  Play,
  Power,
  Sun,
  Moon,
  Pencil,
} from "lucide-react";
import { formatClinicTime, getClinicTimeString, isOnlineAppointment, isProcedureAppointment, sortAppointmentsForDashboard } from "@/lib/utils";
import { SHIFT_LABELS, getAppointmentShift, getShiftTokenPrefix } from "@/lib/session";
import { playBreakBell, playCallBell, unlockAudio } from "@/lib/sound";

interface OperatorDashboardClientProps {
  initialAppointments: Appointment[];
  summary: QueueSummary;
  clinicDate: string;
  services: Service[];
  doctors: Profile[];
  operatorProfile: Profile | null;
  clinicSettings?: ClinicSettings | null;
  initialDoctorBreak?: DoctorBreakInfo | null;
  initialActiveSession?: ActiveSession | null;
}

export function OperatorDashboardClient({
  initialAppointments,
  clinicDate,
  clinicSettings,
  initialDoctorBreak,
  initialActiveSession = null,
  services = [],
}: OperatorDashboardClientProps) {
  const router = useRouter();
  const { success, error } = useToast();
  const [appointments, setAppointments] = useState<Appointment[]>(initialAppointments);
  const [isWalkInModalOpen, setIsWalkInModalOpen] = useState(false);
  const [isProcedureModalOpen, setIsProcedureModalOpen] = useState(false);
  const [isCallModalOpen, setIsCallModalOpen] = useState(false);
  const [selectedAppointmentForNotes, setSelectedAppointmentForNotes] = useState<Appointment | null>(null);
  const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
  // Correcting a wrongly-added patient (e.g. wrong name/address)
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [isEditPatientModalOpen, setIsEditPatientModalOpen] = useState(false);
  const [editPatientName, setEditPatientName] = useState("");
  const [editPatientAddress, setEditPatientAddress] = useState("");
  const [editPatientPhone, setEditPatientPhone] = useState("");
  const [editServiceId, setEditServiceId] = useState("");
  const [isSavingPatient, setIsSavingPatient] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [viewedNoteStamps, setViewedNoteStamps] = useState<Record<string, string>>({});
  const previousStatusesRef = React.useRef<Record<string, { status: string; updated_at: string }> | null>(null);
  const lastBellAtRef = React.useRef(0);
  const lastBreakBellAtRef = React.useRef(0);
  const previousBreakStartedAtRef = React.useRef<string | null>(
    initialDoctorBreak?.on_break ? initialDoctorBreak.started_at : null
  );

  // Doctor Break state for Receptionist view
  const [doctorBreak, setDoctorBreakState] = useState<DoctorBreakInfo | null>(initialDoctorBreak || null);
  const [isBreakScreenMinimized, setIsBreakScreenMinimized] = useState(false);

  // Clinic session (morning / evening shift) state
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(initialActiveSession || null);
  const [isSessionModalOpen, setIsSessionModalOpen] = useState(false);
  const [sessionShift, setSessionShift] = useState<ClinicShift>(initialActiveSession?.shift || "morning");
  const [sessionDate, setSessionDate] = useState(clinicDate);
  const [sessionTime, setSessionTime] = useState(initialActiveSession?.start_time || "");
  const [isStartingSession, setIsStartingSession] = useState(false);
  const [isEndingSession, setIsEndingSession] = useState(false);

  React.useEffect(() => {
    setDoctorBreakState(initialDoctorBreak || null);
  }, [initialDoctorBreak]);

  // Re-show the full-screen alert whenever a new break starts
  React.useEffect(() => {
    setIsBreakScreenMinimized(false);
  }, [doctorBreak?.started_at, doctorBreak?.on_break]);

  React.useEffect(() => {
    setActiveSession(initialActiveSession || null);
  }, [initialActiveSession]);

  React.useEffect(() => {
    setSessionDate(clinicDate);
  }, [clinicDate]);

  const canIssueToken = Boolean(activeSession && activeSession.date === clinicDate);

  const scopedAppointments = React.useMemo(() => {
    if (!activeSession) return appointments;
    return appointments.filter(
      (appointment) => getAppointmentShift(appointment) === activeSession.shift
    );
  }, [appointments, activeSession]);

  React.useEffect(() => {
    try {
      const stored = localStorage.getItem("operator_viewed_notes");
      if (stored) setViewedNoteStamps(JSON.parse(stored));
    } catch {
      // ignore
    }
  }, []);

  const notesStamp = (app: Appointment) => app.consultation?.doctor_notes?.trim() || "";

  const hasUnreadNotes = (app: Appointment) => {
    const note = notesStamp(app);
    if (!note || note === "Consultation completed by Doctor") return false;
    return viewedNoteStamps[app.id] !== note;
  };

  const markNotesViewed = (app: Appointment) => {
    setViewedNoteStamps((prev) => {
      const next = { ...prev, [app.id]: notesStamp(app) };
      try {
        localStorage.setItem("operator_viewed_notes", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Success Card states
  const [createdWalkInToken, setCreatedWalkInToken] = useState<{
    token_num: string;
    queue_pos: number;
    patient_name: string;
    time: string;
    address?: string;
  } | null>(null);

  const [createdCallReservation, setCreatedCallReservation] = useState<{
    patient_name: string;
    phone: string;
    time: string;
    date: string;
    is_online: boolean;
    shift: ClinicShift;
  } | null>(null);

  const [createdProcedureToken, setCreatedProcedureToken] = useState<{
    token_num: string;
    queue_pos: number;
    patient_name: string;
    time: string;
    address?: string;
    service_name?: string;
  } | null>(null);

  // Form states for walk-in token
  const [patientName, setPatientName] = useState("");
  const [patientAddress, setPatientAddress] = useState("");
  const [isSubmittingWalkIn, setIsSubmittingWalkIn] = useState(false);

  // Form states for procedure token
  const [procedureName, setProcedureName] = useState("");
  const [procedureAddress, setProcedureAddress] = useState("");
  const [procedureServiceId, setProcedureServiceId] = useState("");
  const [isSubmittingProcedure, setIsSubmittingProcedure] = useState(false);

  // Form states for call appointment
  const [callName, setCallName] = useState("");
  const [callPhone, setCallPhone] = useState("");
  const [callDate, setCallDate] = useState(clinicDate);
  const [callTime, setCallTime] = useState("18:00");
  const [callShift, setCallShift] = useState<ClinicShift>(
    initialActiveSession?.shift || "morning"
  );
  const [callIsOnline, setCallIsOnline] = useState(false);
  const [callNotes, setCallNotes] = useState("");
  const [isSubmittingCall, setIsSubmittingCall] = useState(false);

  // Live services from DB — no hardcoded ordering, updates instantly when procedure is renamed/added
  const canonicalServices = React.useMemo(() => {
    return (services || []).filter((s) => s.is_active !== false);
  }, [services]);

  // Sync state with server props
  React.useEffect(() => {
    setAppointments(initialAppointments);
  }, [initialAppointments]);

  // Keep the call booking date aligned with the clinic date when it rolls over
  React.useEffect(() => {
    setCallDate(clinicDate);
  }, [clinicDate]);

  const ringBell = React.useCallback(() => {
    const now = Date.now();
    if (now - lastBellAtRef.current < 3000) return;
    lastBellAtRef.current = now;
    playCallBell();
  }, []);

  const ringBreakBell = React.useCallback(() => {
    const now = Date.now();
    if (now - lastBreakBellAtRef.current < 3000) return;
    lastBreakBellAtRef.current = now;
    playBreakBell();
  }, []);

  // Fallback: ring the separate break chime when the doctor goes on break
  React.useEffect(() => {
    const startedAt = doctorBreak?.on_break ? doctorBreak.started_at : null;
    const previous = previousBreakStartedAtRef.current;

    if (startedAt && startedAt !== previous) {
      ringBreakBell();
    }

    previousBreakStartedAtRef.current = startedAt;
  }, [doctorBreak, ringBreakBell]);

  // Unlock audio automatically on the operator's first interaction so the doctor's bell can play
  React.useEffect(() => {
    const onGesture = () => {
      void unlockAudio();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void unlockAudio();
      }
    };
    window.addEventListener("pointerdown", onGesture);
    window.addEventListener("keydown", onGesture);
    window.addEventListener("touchstart", onGesture, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    void unlockAudio();
    return () => {
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
      window.removeEventListener("touchstart", onGesture);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Fallback: ring when a patient's status becomes "called" after a data refresh
  React.useEffect(() => {
    const previous = previousStatusesRef.current;
    const next: Record<string, { status: string; updated_at: string }> = {};
    let calledNow = false;

    for (const app of appointments) {
      next[app.id] = { status: app.status, updated_at: app.updated_at };
      const prev = previous?.[app.id];

      if (
        prev &&
        app.status === "called" &&
        (prev.status !== "called" || prev.updated_at !== app.updated_at)
      ) {
        calledNow = true;
      }
    }

    previousStatusesRef.current = next;
    if (calledNow) ringBell();
  }, [appointments, ringBell]);

  // Supabase Realtime synchronization + cross-device call bell
  const handleStatusChangeRealtime = React.useCallback(
    (payload: { appointmentId: string; status: AppointmentStatus; completed_at?: string; updated_at?: string }) => {
      setAppointments((prev) =>
        prev.map((a) => {
          if (a.id !== payload.appointmentId) return a;
          const updated: Appointment = { ...a, status: payload.status };
          if (payload.updated_at) updated.updated_at = payload.updated_at;
          if (payload.completed_at) {
            updated.consultation = {
              ...(a.consultation || {
                id: "",
                appointment_id: a.id,
                doctor_id: "",
                started_at: payload.completed_at,
                created_at: payload.completed_at,
                updated_at: payload.completed_at,
              }),
              completed_at: payload.completed_at,
            };
          }
          return updated;
        })
      );
    },
    []
  );

  const { sendStatusChange } = useRealtimeAppointments({
    clinicDate,
    onUpdate: () => {
      router.refresh();
    },
    onStatusChange: handleStatusChangeRealtime,
    onCallBell: ringBell,
    onBreakBell: ringBreakBell,
  });

  // Memoized live summary calculations for maximum performance & 0 lag
  const summary: QueueSummary = React.useMemo(() => {
    let waiting = 0;
    let called = 0;
    let in_consultation = 0;
    let completed = 0;
    let cancelled = 0;
    let no_show = 0;
    let total = 0;

    for (let i = 0; i < scopedAppointments.length; i++) {
      const a = scopedAppointments[i];
      if (isProcedureAppointment(a)) continue;
      if (a.token != null) total++;
      if (a.status === "waiting" && a.token != null) waiting++;
      else if (a.status === "called" && a.token != null) called++;
      else if (a.status === "in_consultation") in_consultation++;
      else if (a.status === "completed") completed++;
      else if (a.status === "cancelled") cancelled++;
      else if (a.status === "no_show") no_show++;
    }

    return {
      total,
      waiting,
      called,
      in_consultation,
      completed,
      cancelled,
      no_show,
    };
  }, [scopedAppointments]);

  const callBookingsCount = React.useMemo(() => {
    return scopedAppointments.filter(
      (a) => a.appointment_type === "scheduled" && a.token == null && a.status !== "completed" && a.status !== "no_show"
    ).length;
  }, [scopedAppointments]);

  // Procedure counts
  const procedureCount = React.useMemo(() => {
    return scopedAppointments.filter((a) => isProcedureAppointment(a)).length;
  }, [scopedAppointments]);

  const completeProcedureCount = React.useMemo(() => {
    return scopedAppointments.filter(
      (a) => isProcedureAppointment(a) && a.status === "completed"
    ).length;
  }, [scopedAppointments]);

  // Online patient counts — only appointments explicitly marked as online by the operator
  const onlinePatientCount = React.useMemo(() => {
    return scopedAppointments.filter((a) => isOnlineAppointment(a)).length;
  }, [scopedAppointments]);

  const onlinePatientCompleteCount = React.useMemo(() => {
    return scopedAppointments.filter(
      (a) => isOnlineAppointment(a) && a.status === "completed"
    ).length;
  }, [scopedAppointments]);

  const simpleCompletedCount = React.useMemo(() => {
    return scopedAppointments.filter(
      (a) => a.status === "completed" && !isOnlineAppointment(a) && !isProcedureAppointment(a)
    ).length;
  }, [scopedAppointments]);

  const recordsSectionRef = React.useRef<HTMLDivElement>(null);

  const handleCardFilter = (id: string) => {
    setFilter(id);
    window.requestAnimationFrame(() => {
      recordsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const nextEstimatedToken = React.useMemo(() => {
    if (!activeSession) return "Start Session";
    const sessionTokenCount = scopedAppointments.filter(
      (a) => a.token != null && !isProcedureAppointment(a)
    ).length;
    return `${getShiftTokenPrefix(activeSession.shift)}${String(
      sessionTokenCount + 1
    ).padStart(3, "0")}`;
  }, [scopedAppointments, activeSession]);

  const nextEstimatedProcedureToken = React.useMemo(() => {
    if (!activeSession) return "Start Session";
    const procedureTokenCount = appointments.filter(
      (a) =>
        a.token?.token_number?.trim().toUpperCase().startsWith("P-") ?? false
    ).length;
    return `P-${String(procedureTokenCount + 1).padStart(3, "0")}`;
  }, [appointments, activeSession]);

  // 0. Start a clinic session (morning / evening)
  const handleStartSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionDate) {
      error("Date Required", "Please select the session date");
      return;
    }
    if (!sessionTime) {
      error("Time Required", "Please select the session start time");
      return;
    }

    setIsStartingSession(true);
    try {
      const res = await startSession({
        shift: sessionShift,
        session_date: sessionDate,
        start_time: sessionTime,
      });

      if (res.success && res.data) {
        setActiveSession(res.data);
        setIsSessionModalOpen(false);
        success(
          "Session Started! ✅",
          `${SHIFT_LABELS[sessionShift]} session started at ${formatClinicTime(sessionTime)}. Tokens will start from ${getShiftTokenPrefix(sessionShift)}001.`
        );
        router.refresh();
      } else {
        error("Session Failed", res.error || "Could not start session");
      }
    } catch {
      error("Error", "An unexpected error occurred while starting the session");
    } finally {
      setIsStartingSession(false);
    }
  };

  const handleEndSession = async () => {
    if (!activeSession) return;
    const endedShift = activeSession.shift;

    setIsEndingSession(true);
    try {
      const res = await endSession(clinicDate);

      if (res.success) {
        setActiveSession(null);
        success(
          "Session Ended",
          `${SHIFT_LABELS[endedShift]} session has been ended. Tokens are blocked until a new session starts.`
        );
        router.refresh();
      } else {
        error("End Session Failed", res.error || "Could not end session");
      }
    } catch {
      error("Error", "An unexpected error occurred while ending the session");
    } finally {
      setIsEndingSession(false);
    }
  };

  const closeWalkInModal = () => {
    setPatientName("");
    setPatientAddress("");
    setCreatedWalkInToken(null);
    setIsWalkInModalOpen(false);
  };

  // 1. Handle Walk-in Token Booking (Immediate physical arrival)
  const handleQuickBookWalkIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canIssueToken) {
      error("Start Session First", "Please start a clinic session (date & time) before issuing a token.");
      return;
    }
    if (!patientName.trim()) {
      error("Name Required", "Please enter patient name");
      return;
    }

    setIsSubmittingWalkIn(true);
    try {
      const res = await quickBookToken({
        full_name: patientName.trim(),
        address: patientAddress.trim() || undefined,
        appointment_date: clinicDate,
      });

      if (res.success && res.data) {
        setCreatedWalkInToken({
          token_num: res.data.token?.token_num || "P-001",
          queue_pos: res.data.token?.queue_pos || 1,
          patient_name: patientName.trim(),
          time: res.data.appointment_time,
          address: patientAddress.trim() || undefined,
        });
        success(
          "Walk-In Token Issued! 🎉",
          `Assigned ${res.data.token?.token_num || "Token"} to ${patientName.trim()}`
        );
        setPatientName("");
        setPatientAddress("");
        router.refresh();
      } else {
        error("Booking Failed", res.error || "Could not issue token");
      }
    } catch {
      error("Error", "An unexpected error occurred while booking token");
    } finally {
      setIsSubmittingWalkIn(false);
    }
  };

  // 2. Handle Procedure Patient (Immediate procedure token)
  const handleQuickBookProcedure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canIssueToken) {
      error("Start Session First", "Please start a clinic session (date & time) before issuing a token.");
      return;
    }
    if (!procedureName.trim()) {
      error("Name Required", "Please enter patient name");
      return;
    }
    if (!procedureServiceId) {
      error("Procedure Required", "Please select a procedure");
      return;
    }

    setIsSubmittingProcedure(true);
    try {
      const res = await quickBookToken({
        full_name: procedureName.trim(),
        address: procedureAddress.trim() || undefined,
        appointment_date: clinicDate,
        service_id: procedureServiceId,
      });

      if (res.success && res.data) {
        const service = canonicalServices.find((s) => s.id === procedureServiceId);
        setCreatedProcedureToken({
          token_num: res.data.token?.token_num || "",
          queue_pos: res.data.token?.queue_pos || 1,
          patient_name: procedureName.trim(),
          time: res.data.appointment_time,
          address: procedureAddress.trim() || undefined,
          service_name: service?.name,
        });
        success(
          "Procedure Token Issued! ✨",
          `Assigned ${res.data.token?.token_num || "Token"} to ${procedureName.trim()}`
        );
        setProcedureName("");
        setProcedureAddress("");
        setProcedureServiceId("");
        router.refresh();
      } else {
        error("Booking Failed", res.error || "Could not issue procedure token");
      }
    } catch {
      error("Error", "An unexpected error occurred while booking procedure");
    } finally {
      setIsSubmittingProcedure(false);
    }
  };

  // 3. Handle Advance Call Booking (Phone reservation)
  const handleBookCallAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canIssueToken) {
      error("Start Session First", "Please start a clinic session (date & time) before booking a call appointment.");
      return;
    }
    if (!callName.trim()) {
      error("Name Required", "Please enter patient name");
      return;
    }
    setIsSubmittingCall(true);
    try {
      const res = await bookCallAppointment({
        full_name: callName.trim(),
        phone: callPhone.trim(),
        appointment_date: callDate || clinicDate,
        appointment_time: callTime,
        notes: callNotes.trim() || undefined,
        is_online: callIsOnline,
        shift: callShift,
      });

      if (res.success && res.data) {
        setCreatedCallReservation({
          patient_name: callName.trim(),
          phone: callPhone.trim(),
          time: callTime,
          date: callDate || clinicDate,
          is_online: callIsOnline,
          shift: callShift,
        });
        success(
          "Call Appointment Reserved! 📞",
          `Reserved for ${callName.trim()} on ${callDate || clinicDate} at ${formatClinicTime(callTime)}`
        );
        setCallName("");
        setCallPhone("");
        setCallDate(clinicDate);
        setCallTime("18:00");
        setCallShift(activeSession?.shift || "morning");
        setCallIsOnline(false);
        setCallNotes("");
        router.refresh();
      } else {
        error("Call Booking Failed", res.error || "Could not reserve appointment");
      }
    } catch {
      error("Error", "An unexpected error occurred");
    } finally {
      setIsSubmittingCall(false);
    }
  };

  // 3. Handle Physical Arrival Check-In for Call Booking (Issue active Token)
  const handleCheckInCallPatient = async (appointmentId: string, patientName?: string) => {
    if (!canIssueToken) {
      error("Start Session First", "Please start a clinic session (date & time) before issuing a token.");
      return;
    }
    setLoadingAction(appointmentId);
    try {
      const res = await checkInCallAppointment(appointmentId);
      if (res.success && res.data) {
        success(
          "Patient Checked-In! 🎟️",
          `${patientName || "Patient"} arrived! Issued Token: ${res.data.token_number} (Added to Doctor Queue)`
        );
        router.refresh();
      } else {
        error("Check-In Failed", res.error || "Could not check in patient");
      }
    } catch {
      error("Error", "An unexpected error occurred");
    } finally {
      setLoadingAction(null);
    }
  };

  // 4. Handle Mark Absent / Skip
  const handleMarkAbsent = async (appointmentId: string, patientName?: string) => {
    setLoadingAction(appointmentId);
    const nowIso = new Date().toISOString();
    setAppointments((prev) =>
      prev.map((a) => (a.id === appointmentId ? { ...a, status: "no_show", updated_at: nowIso } : a))
    );
    sendStatusChange({
      appointmentId,
      status: "no_show",
      updated_at: nowIso,
    });

    try {
      const res = await updateAppointmentStatus(appointmentId, "no_show");
      if (res.success) {
        success("Patient Marked Absent", `${patientName || "Patient"} marked as Absent (No Show)`);
        router.refresh();
      } else {
        error("Action Failed", res.error);
        router.refresh();
      }
    } finally {
      setLoadingAction(null);
    }
  };

  // 5. Handle Re-Queue (Arrived later)
  const handleReQueue = async (appointmentId: string, patientName?: string) => {
    setLoadingAction(appointmentId);
    const nowIso = new Date().toISOString();
    setAppointments((prev) =>
      prev.map((a) => (a.id === appointmentId ? { ...a, status: "waiting", updated_at: nowIso } : a))
    );
    sendStatusChange({
      appointmentId,
      status: "waiting",
      updated_at: nowIso,
    });

    try {
      const res = await updateAppointmentStatus(appointmentId, "waiting");
      if (res.success) {
        success("Patient Re-Queued", `${patientName || "Patient"} returned to Waiting queue`);
        router.refresh();
      } else {
        error("Action Failed", res.error);
        router.refresh();
      }
    } finally {
      setLoadingAction(null);
    }
  };

  // 6. Correct a wrongly-added patient (fix name/address/phone on the spot)
  const openEditPatient = (app: Appointment) => {
    setEditingAppointment(app);
    setEditPatientName(app.patient?.full_name || "");
    setEditPatientAddress(app.patient?.address || "");
    const phone = app.patient?.phone || "";
    // Hide auto-generated placeholder phone numbers so the operator can type the real one
    setEditPatientPhone(phone.startsWith("+92-") ? "" : phone);
    setEditServiceId(app.service_id || app.service?.id || "");
    setIsEditPatientModalOpen(true);
  };

  const closeEditPatient = () => {
    if (isSavingPatient) return;
    setIsEditPatientModalOpen(false);
    setEditingAppointment(null);
  };

  const handleSavePatientEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAppointment) return;

    if (!editPatientName.trim()) {
      error("Name Required", "Please enter the patient name");
      return;
    }

    setIsSavingPatient(true);
    try {
      const isProcedure = isProcedureAppointment(editingAppointment);
      const res = await updateAppointmentPatient(editingAppointment.id, {
        full_name: editPatientName,
        address: editPatientAddress,
        phone: editPatientPhone || undefined,
        service_id: isProcedure ? editServiceId || null : undefined,
      });

      if (res.success && res.data) {
        const updated = res.data;
        const selectedService = isProcedure
          ? canonicalServices.find((s) => s.id === editServiceId)
          : undefined;
        setAppointments((prev) =>
          prev.map((a) =>
            a.id === editingAppointment.id && a.patient
              ? {
                  ...a,
                  service_id: isProcedure ? editServiceId || null : a.service_id,
                  service: isProcedure ? selectedService : a.service,
                  patient: {
                    ...a.patient,
                    full_name: updated.full_name,
                    address: updated.address,
                    phone: updated.phone,
                  },
                }
              : a
          )
        );
        success("Patient Corrected", "Patient details updated successfully.");
        setIsEditPatientModalOpen(false);
        setEditingAppointment(null);
        router.refresh();
      } else {
        error("Update Failed", res.error || "Could not update patient details");
      }
    } catch {
      error("Error", "An unexpected error occurred");
    } finally {
      setIsSavingPatient(false);
    }
  };

  const filteredList = React.useMemo(() => {
    const filtered = scopedAppointments.filter((a) => {
      if (filter === "all") return !isProcedureAppointment(a);
      if (filter === "active") return (a.status === "waiting" || a.status === "called" || a.status === "in_consultation") && a.token != null && !isProcedureAppointment(a);
      if (filter === "call_bookings") return a.appointment_type === "scheduled" && a.token == null && a.status !== "no_show" && a.status !== "completed";
      if (filter === "procedure") return isProcedureAppointment(a);
      if (filter === "complete_procedure") return isProcedureAppointment(a) && a.status === "completed";
      if (filter === "online") return isOnlineAppointment(a);
      if (filter === "online_complete") return isOnlineAppointment(a) && a.status === "completed";
      if (filter === "completed") {
        return a.status === "completed" && !isOnlineAppointment(a) && !isProcedureAppointment(a);
      }
      if (filter === "no_show") return a.status === "no_show";
      return true;
    });
    return sortAppointmentsForDashboard(filtered);
  }, [scopedAppointments, filter]);

  const isProcedureView = filter === "procedure" || filter === "complete_procedure";

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Action Header - Clean Luxury Banner */}
      <div className="p-6 rounded-3xl bg-[#FCFAF6] border border-[#E8DFD1] aesthetic-card-shadow flex flex-col xl:flex-row xl:items-center justify-between gap-5">
        <div className="min-w-0">
          <h2 className="text-2xl sm:text-3xl font-serif font-bold text-[#1A120B] dark:text-[#FFFFFF] tracking-tight">
            Front Desk & Patient Reception
          </h2>
          <p className="text-sm sm:text-base text-[#8C6843] dark:text-[#E5C158] font-bold mt-1">
            Manage walk-in tokens, call bookings, and patient queue in real-time.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {activeSession ? (
              <>
                <span
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border-2 text-xs font-black shadow-sm ${
                    activeSession.shift === "evening"
                      ? "bg-gradient-to-r from-[#EEF2FF] via-[#F5F3FF] to-[#E0E7FF] dark:from-[#1E1B4B] dark:via-[#2E1065] dark:to-[#312E81] text-[#5B21B6] dark:text-[#DDD6FE] border-[#8B5CF6] dark:border-[#7C3AED] shadow-[0_0_14px_rgba(124,58,237,0.22)]"
                      : "bg-gradient-to-r from-[#FEF9C3] via-[#FEF3C7] to-[#FDE68A] dark:from-[#2A1F0F] dark:via-[#3A2A10] dark:to-[#4A3510] text-[#92400E] dark:text-[#FCD34D] border-[#F59E0B] dark:border-[#B45309] shadow-[0_0_14px_rgba(217,119,6,0.18)]"
                  }`}
                >
                  {activeSession.shift === "evening" ? (
                    <Moon className="w-3.5 h-3.5" />
                  ) : (
                    <Sun className="w-3.5 h-3.5" />
                  )}
                  <span
                    className={`w-2 h-2 rounded-full animate-pulse ${
                      activeSession.shift === "evening" ? "bg-[#7C3AED] dark:bg-[#A78BFA]" : "bg-[#D97706] dark:bg-[#FCD34D]"
                    }`}
                  />
                  {SHIFT_LABELS[activeSession.shift]} session active
                  {activeSession.start_time ? `  ${formatClinicTime(activeSession.start_time)}` : ""}
                </span>
                <button
                  onClick={handleEndSession}
                  disabled={isEndingSession}
                  title={`End ${SHIFT_LABELS[activeSession.shift]} session`}
                  className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#7F1D1D] via-[#B91C1C] to-[#EF4444] hover:from-[#991B1B] hover:via-[#DC2626] hover:to-[#F87171] text-white border-2 border-[#991B1B] dark:border-[#F87171] font-bold text-xs shadow-sm transition-all duration-200 flex items-center gap-1.5 cursor-pointer hover:-translate-y-0.5 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Power className="w-3.5 h-3.5 text-white" />
                  <span>{isEndingSession ? "Ending..." : "End Session"}</span>
                </button>
              </>
            ) : (
              <button
                onClick={() => {
                  setSessionShift("morning");
                  setSessionDate(clinicDate);
                  setSessionTime(getClinicTimeString());
                  setIsSessionModalOpen(true);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#065F46] via-[#047857] to-[#10B981] hover:from-[#047857] hover:via-[#059669] hover:to-[#34D399] text-white border-2 border-[#064E3B] dark:border-[#34D399] font-bold text-xs shadow-sm transition-all duration-200 flex items-center gap-1.5 cursor-pointer hover:-translate-y-0.5 active:scale-[0.98]"
              >
                <Play className="w-3.5 h-3.5 text-white" />
                <span>Start Session</span>
              </button>
            )}
          </div>
        </div>

        {/* Quick Action Buttons */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 xl:gap-3">

          {/* Button 1: Walk-In Token */}
          <button
            onClick={() => {
              if (!canIssueToken) {
                error("Start Session First", "Please start a clinic session (date & time) before issuing a token.");
                return;
              }
              setPatientName("");
              setPatientAddress("");
              setCreatedWalkInToken(null);
              setIsWalkInModalOpen(true);
            }}
            title={canIssueToken ? "Issue a walk-in token" : "Start a session first"}
            className={`px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#5C3D22] via-[#8C6843] to-[#B08A5C] hover:from-[#6F4E2E] hover:via-[#A07A50] hover:to-[#C29A6B] text-white dark:from-[#8C6843] dark:via-[#D4AF37] dark:to-[#E5C158] dark:hover:from-[#A07A50] dark:hover:to-[#F0D27A] dark:text-[#12100E] font-bold text-xs sm:text-sm shadow-md shadow-[#8C6843]/30 hover:shadow-lg transition-all duration-200 flex items-center gap-2 shrink-0 whitespace-nowrap border-2 border-[#4A3018] dark:border-[#E5C158] cursor-pointer hover:-translate-y-0.5 active:scale-[0.98] ${
              canIssueToken ? "" : "opacity-50 grayscale"
            }`}
          >
            <Ticket className="w-4.5 h-4.5 text-white dark:text-[#12100E]" />
            <span>+ Walk-In Token</span>
          </button>

          {/* Button 2: Procedure Patient */}
          <button
            onClick={() => {
              if (!canIssueToken) {
                error("Start Session First", "Please start a clinic session (date & time) before issuing a token.");
                return;
              }
              setIsProcedureModalOpen(true);
            }}
            title={canIssueToken ? "Add a procedure patient" : "Start a session first"}
            className={`px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#9A3412] via-[#C2410C] to-[#F97316] hover:from-[#7C2D12] hover:via-[#9A3412] hover:to-[#EA580C] text-white dark:from-[#9A3412] dark:via-[#C2410C] dark:to-[#F97316] dark:border-[#FDBA74] font-bold text-xs sm:text-sm shadow-md shadow-[#C2410C]/30 hover:shadow-lg transition-all duration-200 flex items-center gap-2 shrink-0 whitespace-nowrap border-2 border-[#7C2D12] cursor-pointer hover:-translate-y-0.5 active:scale-[0.98] ${
              canIssueToken ? "" : "opacity-50 grayscale"
            }`}
          >
            <Sparkles className="w-4.5 h-4.5 text-white" />
            <span>+ Procedure</span>
          </button>

          {/* Button 3: Call Appointment */}
          <button
            onClick={() => {
              if (!canIssueToken) {
                error("Start Session First", "Please start a clinic session (date & time) before booking a call appointment.");
                return;
              }
              setCallShift(activeSession?.shift || "morning");
              setIsCallModalOpen(true);
            }}
            title={canIssueToken ? "Book a call appointment" : "Start a session first"}
            className={`px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#075985] via-[#0284C7] to-[#38BDF8] hover:from-[#0C4A6E] hover:via-[#0369A1] hover:to-[#0EA5E9] text-white dark:from-[#0C4A6E] dark:via-[#0369A1] dark:to-[#0EA5E9] dark:border-[#38BDF8] font-bold text-xs sm:text-sm shadow-md shadow-[#0284C7]/30 hover:shadow-lg transition-all duration-200 flex items-center gap-2 shrink-0 whitespace-nowrap border-2 border-[#0C4A6E] cursor-pointer hover:-translate-y-0.5 active:scale-[0.98] ${
              canIssueToken ? "" : "opacity-50 grayscale"
            }`}
          >
            <PhoneCall className="w-4.5 h-4.5 text-white" />
            <span>+ Book Call Appointment</span>
          </button>
        </div>
      </div>

      {/* Full-screen Doctor Break Mode for Operator */}
      {doctorBreak?.on_break && !isBreakScreenMinimized && (
        <DoctorBreakScreen
          mode="operator"
          breakInfo={doctorBreak}
          onMinimize={() => setIsBreakScreenMinimized(true)}
        />
      )}

      {/* Doctor Break Alert Banner for Operator */}
      {doctorBreak?.on_break && (
        <DoctorBreakBanner
          breakInfo={doctorBreak}
          onEndBreak={async () => {}}
          isLoading={false}
          isDoctorView={false}
        />
      )}

      {/* KPI Stats Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 auto-rows-fr gap-3.5 sm:gap-4">
        <StatCard
          title={activeSession ? `${SHIFT_LABELS[activeSession.shift]} Patients` : "Today Total Patients"}
          value={summary.total}
          icon={Users}
          variant="yellow"
          active={filter === "all"}
          onClick={() => handleCardFilter("all")}
        />
        <StatCard
          title="Active Waiting"
          value={summary.waiting}
          icon={Clock}
          variant="rose"
          active={filter === "active"}
          onClick={() => handleCardFilter("active")}
        />
        <StatCard
          title="Call Bookings"
          value={callBookingsCount}
          icon={PhoneCall}
          variant="sky"
          active={filter === "call_bookings"}
          onClick={() => handleCardFilter("call_bookings")}
        />
        <StatCard
          title="Completed"
          value={simpleCompletedCount}
          icon={CheckCircle2}
          variant="emerald"
          active={filter === "completed"}
          onClick={() => handleCardFilter("completed")}
        />

        {/* Row 2: Online & Procedure Metrics */}
        <StatCard
          title="Online Patient"
          value={onlinePatientCount}
          icon={Globe}
          variant="sky"
          className="order-7 md:order-5"
          active={filter === "online"}
          onClick={() => handleCardFilter("online")}
        />
        <StatCard
          title="Online Patient Complete"
          value={onlinePatientCompleteCount}
          icon={UserCheck}
          variant="emerald"
          className="order-8 md:order-6"
          active={filter === "online_complete"}
          onClick={() => handleCardFilter("online_complete")}
        />
        <StatCard
          title="Procedure"
          value={procedureCount}
          icon={Sparkles}
          variant="yellow"
          className="order-5 md:order-7"
          active={filter === "procedure"}
          onClick={() => handleCardFilter("procedure")}
        />
        <StatCard
          title="Complete Procedure"
          value={completeProcedureCount}
          icon={CheckCheck}
          variant="red"
          className="order-6 md:order-8"
          active={filter === "complete_procedure"}
          onClick={() => handleCardFilter("complete_procedure")}
        />
      </div>

      {/* Live Reception Queue Table */}
      <div ref={recordsSectionRef} className="rounded-3xl border border-[#E8DFD1] bg-[#FCFAF6] overflow-hidden aesthetic-card-shadow scroll-mt-24">
        <div className="px-7 py-5 border-b border-[#E8DFD1] bg-[#FAF7F2] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <h3 className="text-base sm:text-lg font-serif font-bold text-[#1A120B] dark:text-[#FAF7F2]">
              {filter === "procedure"
                ? "Procedure Patients"
                : filter === "complete_procedure"
                ? "Completed Procedures"
                : filter === "online"
                ? "Online Patients"
                : filter === "online_complete"
                ? "Completed Online Patients"
                : filter === "active"
                ? "Active Queue Patients"
                : filter === "call_bookings"
                ? "Call Bookings"
                : filter === "completed"
                ? "Completed Consultations"
                : filter === "no_show"
                ? "Absent / Not Present"
                : activeSession
                ? `${SHIFT_LABELS[activeSession.shift]} Patients`
                : "All Today's Patients"}
            </h3>
            <span className="text-xs sm:text-sm font-bold text-[#1A120B] dark:text-[#FAF7F2] bg-[#FAF7F2] dark:bg-[#1A2230] px-3.5 py-1.5 rounded-xl border-2 border-[#8C6843] dark:border-[#34D399] shadow-2xs whitespace-nowrap inline-flex items-center justify-center">
              {filteredList.length} Records
            </span>
          </div>

          <div className="flex items-center gap-1.5 p-1.5 bg-[#F4EFE6] dark:bg-[#1A2234] rounded-2xl border border-[#E9DFD1] dark:border-[#2D3E58] overflow-x-auto max-w-full custom-scrollbar">
            {[
              { id: "all", label: "All Patients" },
              { id: "active", label: "Active Queue" },
              { id: "call_bookings", label: `Call Bookings (${callBookingsCount})` },
              { id: "procedure", label: `Procedure (${procedureCount})` },
              { id: "online", label: `Online (${onlinePatientCount})` },
              { id: "completed", label: "Completed" },
              { id: "no_show", label: "Not Present" },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={`whitespace-nowrap px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-black transition-all duration-150 ${
                  filter === f.id
                    ? "bg-[#1E1915] text-[#FAF7F2] shadow-sm shadow-[#1E1915]/10"
                    : "text-[#1A120B] dark:text-[#FAF7F2] hover:text-[#1E1915] hover:bg-[#EFE6D8]/80 dark:hover:bg-[#20293A]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-[#1E1915]">
            <thead className="bg-[#F4EFE6] text-lg font-black tracking-wider text-[#1A120B] border-b border-[#E8DFD1]">
              <tr>
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Token</th>
                {isProcedureView && (
                  <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Procedure & Fee</th>
                )}
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Patient Name</th>
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Address / Phone</th>
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Reserved Time</th>
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Status</th>
                <th className="px-6 py-5 text-center font-black text-base sm:text-lg text-[#1A120B]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE6D8]">
              {filteredList.length === 0 ? (
                <tr>
                  <td colSpan={isProcedureView ? 7 : 6} className="px-6 py-14 text-center text-[#8C6843] dark:text-[#E5C158]">
                    <div className="max-w-sm mx-auto space-y-1.5 py-2">
                      <p className="font-bold text-lg text-[#1A120B] dark:text-[#FFFFFF]">No patients found</p>
                      <p className="text-base text-[#8C6843] dark:text-[#E5C158] font-bold">No records matching the selected queue filter.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredList.map((app) => (
                  <tr
                    key={app.id}
                    className={`transition-colors duration-150 ${
                      app.status === "no_show"
                        ? ""
                        : "hover:bg-[#F7F3EB]/50 dark:hover:bg-[#23304A]"
                    } ${
                      app.status === "in_consultation"
                        ? "bg-[#FAF5FF] dark:bg-[#241A38]"
                        : app.status === "no_show"
                        ? ""
                        : app.appointment_type === "scheduled" && !app.token
                        ? "bg-[#F0F9FF]/40 dark:bg-[#16263A]"
                        : ""
                    }`}
                  >
                    {/* Token / Type */}
                    <td className="px-6 py-4 text-center">
                      {app.token ? (
                        <span className="font-mono font-black text-base text-[#1A120B] bg-[#F4EFE6] px-3.5 py-1.5 rounded-xl border-2 border-[#8C6843] dark:border-[#D4AF37] inline-block shadow-2xs">
                          {app.token.token_number}
                        </span>
                      ) : isOnlineAppointment(app) ? (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#ECFDF5] text-[#047857] border border-[#A7F3D0] text-base font-bold font-mono whitespace-nowrap">
                          <Globe className="w-4 h-4" />
                          Online
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#E0F2FE] text-[#1A120B] border border-[#BAE6FD] text-base font-bold font-mono whitespace-nowrap">
                          <PhoneCall className="w-4 h-4" />
                          Call Booking
                        </span>
                      )}
                    </td>

                    {/* Procedure & Price */}
                    {isProcedureView && (
                      <td className="px-6 py-4 text-center">
                        {app.service ? (
                          <div className="inline-flex flex-col items-center">
                            <span className="font-bold text-xs px-2.5 py-1 rounded-xl bg-[#FAF7F2] dark:bg-[#1E293B] border border-[#E8DFD1] dark:border-[#334155] text-[#1A120B] dark:text-white">
                              {app.service.name}
                            </span>
                            <span className="text-[11px] font-mono font-bold text-[#8C6843] dark:!text-[#34D399] mt-0.5">
                              {app.custom_amount != null
                                ? `Rs ${Number(app.custom_amount).toLocaleString()}`
                                : "Fee pending"}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-[#A89887] font-medium">-</span>
                        )}
                      </td>
                    )}

                    {/* Patient Name */}
                    <td className="px-6 py-4 text-center">
                      <div className="font-bold text-[#1A120B] text-base">
                        {app.patient?.full_name}
                      </div>
                    </td>

                    {/* Address / Phone */}
                    <td className="px-6 py-4 text-center">
                      {app.patient?.address?.trim() ? (
                        <div className="inline-flex max-w-[240px] items-start gap-1.5 text-left text-[#1A120B] text-sm font-bold bg-[#F4EFE6] px-3.5 py-1.5 rounded-xl border border-[#E9DFD1]">
                          <MapPin className="mt-0.5 w-4 h-4 shrink-0 text-[#A8835A]" />
                          <span className="break-words">{app.patient.address}</span>
                        </div>
                      ) : app.patient?.phone && !app.patient.phone.startsWith("+92-") ? (
                        <div className="inline-flex items-center gap-1.5 text-[#1A120B] font-mono text-base font-bold bg-[#F4EFE6] px-3.5 py-1.5 rounded-xl border border-[#E9DFD1]">
                          <Phone className="w-4 h-4 text-[#A8835A]" />
                          {app.patient.phone}
                        </div>
                      ) : app.patient?.phone ? (
                        <span className="text-[#1A120B] font-mono text-base font-bold">{app.patient.phone}</span>
                      ) : (
                        <span className="text-[#A89887] text-base font-medium">—</span>
                      )}
                    </td>

                    {/* Slot Time */}
                    <td className="px-6 py-4 text-center">
                      <span className="px-3.5 py-1.5 rounded-xl bg-[#F4EFE6] border border-[#E9DFD1] text-base font-bold text-[#1A120B] inline-flex items-center gap-1.5 shadow-2xs whitespace-nowrap">
                        <Clock className="w-4 h-4 text-[#A8835A]" />
                        {formatClinicTime(app.appointment_time)}
                      </span>
                    </td>

                    {/* Status */}
                    <td className="px-6 py-4 text-center">
                      {app.token ? (
                        <StatusBadge status={app.status} />
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-xl bg-[#FAF7F2] dark:bg-[#1A2230] text-[#0284C7] dark:text-[#38BDF8] border-2 border-[#0284C7] dark:border-[#38BDF8] text-xs font-black shadow-2xs whitespace-nowrap">
                          <Clock className="w-3.5 h-3.5 text-[#0284C7] dark:text-[#38BDF8] animate-pulse" />
                          Awaiting Arrival
                        </span>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="px-6 py-4 text-center space-x-2">
                      {/* Correct a wrongly-added patient */}
                      <button
                        type="button"
                        onClick={() => openEditPatient(app)}
                        className="px-3 py-1.5 rounded-xl bg-[#FAF7F2] hover:bg-[#F4EFE6] dark:bg-[#1A2234] dark:hover:bg-[#223048] text-[#8C6843] dark:text-[#E5C158] border border-[#D8C5AD] dark:border-[#2D3D54] text-xs font-bold transition inline-flex items-center gap-1 shadow-2xs whitespace-nowrap"
                        title="Edit patient details to correct a mistake"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>

                      {/* Call Booking not yet checked in -> Show Check-In & Give Token button */}
                      {!app.token && app.status !== "no_show" && app.status !== "completed" && (
                        <button
                          type="button"
                          onClick={() => handleCheckInCallPatient(app.id, app.patient?.full_name)}
                          disabled={loadingAction === app.id || !canIssueToken}
                          title={canIssueToken ? "Issue a token for this arrived patient" : "Start a session first"}
                          className="px-3.5 py-1.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] font-bold text-xs shadow-sm transition inline-flex items-center justify-center border border-[#2B1E14] whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Arrived (Give Token)
                        </button>
                      )}

                      {/* If patient is waiting with token, allow marking absent */}
                      {app.token && (app.status === "waiting" || app.status === "called") && (
                        <button
                          type="button"
                          onClick={() => handleMarkAbsent(app.id, app.patient?.full_name)}
                          disabled={loadingAction === app.id}
                          className="px-3 py-1.5 rounded-xl bg-transparent hover:bg-[#F4EFE6] dark:hover:bg-[#1A2234] text-[#DC2626] dark:text-[#EF4444] border-2 border-[#DC2626] dark:border-[#EF4444] text-xs font-bold transition inline-flex items-center gap-1 shadow-2xs disabled:opacity-50"
                          title="Patient is not present"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          Skip / Absent
                        </button>
                      )}

                      {/* If patient is absent / no_show, allow re-queuing */}
                      {app.status === "no_show" && (
                        <button
                          type="button"
                          onClick={() => handleReQueue(app.id, app.patient?.full_name)}
                          disabled={loadingAction === app.id}
                          className="px-3 py-1.5 rounded-xl bg-[#FFF9EE] hover:bg-[#FEF3D6] text-[#B45309] border border-[#FDE68A] text-xs font-bold transition inline-flex items-center gap-1 shadow-2xs"
                          title="Patient arrived later"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Re-Queue
                        </button>
                      )}

                      {/* If in consultation */}
                      {app.status === "in_consultation" && (
                        <div className="inline-flex flex-wrap items-center justify-center gap-1.5">
                          <span className="text-xs font-bold text-[#7E22CE] px-3 py-1.5 rounded-xl bg-[#FAF5FF] border border-[#E9D5FF] inline-flex items-center gap-1.5 whitespace-nowrap">
                            <Stethoscope className="w-3.5 h-3.5" /> Inside Dr Room
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              markNotesViewed(app);
                              setSelectedAppointmentForNotes(app);
                              setIsNotesModalOpen(true);
                            }}
                            className="relative px-3.5 py-1.5 rounded-xl bg-[#FAF7F2] hover:bg-[#F4EFE6] text-[#1A120B] border border-[#D8C5AD] text-xs font-bold transition inline-flex items-center gap-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                            title="View Doctor Notes"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#A8835A]" />
                            <span>View Notes</span>
                            {hasUnreadNotes(app) && (
                              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#DC2626] ring-2 ring-[#FFFFFF] dark:ring-[#0E1626]" />
                            )}
                          </button>
                        </div>
                      )}

                      {/* If completed */}
                      {app.status === "completed" && (
                        <button
                          type="button"
                          onClick={() => {
                            markNotesViewed(app);
                            setSelectedAppointmentForNotes(app);
                            setIsNotesModalOpen(true);
                          }}
                          className="relative px-3.5 py-1.5 rounded-xl bg-[#FAF7F2] hover:bg-[#F4EFE6] text-[#1A120B] border border-[#D8C5AD] text-xs font-bold transition inline-flex items-center gap-1.5 shadow-2xs cursor-pointer whitespace-nowrap"
                          title="View Doctor Notes & Follow-Up Date"
                        >
                          <Eye className="w-3.5 h-3.5 text-[#A8835A]" />
                          <span>View Notes</span>
                          {hasUnreadNotes(app) && (
                            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#DC2626] ring-2 ring-[#FFFFFF] dark:ring-[#0E1626]" />
                          )}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal: Correct Wrongly-Added Patient */}
      <Modal
        isOpen={isEditPatientModalOpen}
        onClose={closeEditPatient}
        hideDefaultHeader={true}
        maxWidth="md"
      >
        <div className="p-5 sm:p-6 bg-[#FFFFFF] dark:bg-[#151D2A] rounded-2xl border-2 border-[#D8C5AD] dark:border-[#2D3D54] text-left max-w-md mx-auto shadow-xl relative">
          <ModalCloseButton
            onClick={closeEditPatient}
            className="absolute right-3.5 top-3.5"
          />

          <div className="text-center border-b border-dashed border-[#D8C5AD] dark:border-[#2D3D54] pb-2.5">
            <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] dark:text-[#F8FAFC] uppercase">
              Edit Patient Details
            </h5>
            <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
              Fix a wrong name, address or phone
            </p>
          </div>

          <form onSubmit={handleSavePatientEdit}>
            <div className="py-2.5 space-y-3.5 max-w-[350px] mx-auto w-full">
              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Patient Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="Enter patient name"
                  value={editPatientName}
                  onChange={(e) => setEditPatientName(e.target.value)}
                  className="w-full h-10 px-4 py-2 rounded-xl bg-[#FAF7F2] dark:bg-[#0B0F17] border-2 border-[#BCA58C] dark:border-[#2D3D54] text-[#1A120B] dark:text-[#F8FAFC] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] dark:focus:bg-[#0B0F17] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                />
              </div>

              {editingAppointment && isProcedureAppointment(editingAppointment) && (
                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Procedure
                  </label>
                  <div className="relative">
                    <select
                      value={editServiceId}
                      onChange={(e) => setEditServiceId(e.target.value)}
                      className="w-full h-10 pl-4 pr-10 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs appearance-none cursor-pointer"
                    >
                      <option value="">Select procedure</option>
                      {canonicalServices.map((svc) => (
                        <option key={svc.id} value={svc.id}>
                          {svc.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-[#8C6843] dark:text-[#E5C158] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Address
                </label>
                <input
                  type="text"
                  placeholder="Enter patient address (optional)"
                  value={editPatientAddress}
                  onChange={(e) => setEditPatientAddress(e.target.value)}
                  className="w-full h-10 px-4 py-2 rounded-xl bg-[#FAF7F2] dark:bg-[#0B0F17] border-2 border-[#BCA58C] dark:border-[#2D3D54] text-[#1A120B] dark:text-[#F8FAFC] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] dark:focus:bg-[#0B0F17] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                />
              </div>

              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Phone
                </label>
                <input
                  type="tel"
                  placeholder="Enter patient phone (optional)"
                  value={editPatientPhone}
                  onChange={(e) => setEditPatientPhone(e.target.value)}
                  className="w-full h-10 px-4 py-2 rounded-xl bg-[#FAF7F2] dark:bg-[#0B0F17] border-2 border-[#BCA58C] dark:border-[#2D3D54] text-[#1A120B] dark:text-[#F8FAFC] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] dark:focus:bg-[#0B0F17] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                />
              </div>
            </div>

            <div className="mt-4 pt-3.5 border-t border-dashed border-[#D8C5AD] dark:border-[#2D3D54] flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={closeEditPatient}
                disabled={isSavingPatient}
                className="px-6 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] dark:bg-[#1A2234] dark:hover:bg-[#223048] text-[#4A3522] dark:text-[#F8FAFC] text-xs font-bold transition border border-[#E9DFD1] dark:border-[#2D3D54] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingPatient}
                className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] font-bold text-xs shadow-md transition flex items-center gap-2.5 disabled:opacity-50 border border-[#2B1E14]"
              >
                <Pencil className="w-4 h-4 text-[#D8C5AD]" />
                {isSavingPatient ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* Modal 1: Walk-In Quick Token Issue */}
      <Modal
        isOpen={isWalkInModalOpen}
        onClose={closeWalkInModal}
        hideDefaultHeader={true}
        maxWidth="md"
      >
        {createdWalkInToken ? (
          <div className="p-5 text-center py-4 space-y-3 relative">
            <ModalCloseButton
              onClick={closeWalkInModal}
              className="absolute right-3.5 top-3.5"
            />
            <div className="slip-success-icon w-10 h-10 rounded-2xl mx-auto flex items-center justify-center border shadow-xs">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-xl font-serif font-black text-[#1A120B]">Token Issued Successfully</h4>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">Patient added to the doctor queue.</p>
            </div>

            {/* Aesthetic Confirmation Slip Card */}
            <div
              id="printable-slip"
              className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative"
            >
              <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
                <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                  {clinicSettings?.clinic_name || "Glow Derm"}
                </h5>
                <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                  {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
                </p>
                <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{clinicDate}</p>
                <div className="slip-status-pill inline-block mt-1 px-3 py-0.5 rounded-full text-[11px] font-black border">
                  Status: In Doctor Queue
                </div>
              </div>

              <div className="border-t border-dashed border-[#D8C5AD] mt-3 pt-3 space-y-2.5 text-xs">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Token Number:</span>
                  <span className="inline-flex items-center justify-center rounded-lg border-2 border-[#8C6843] px-2.5 py-0.5 font-black font-mono text-base sm:text-lg text-[#1A120B] tracking-wider">{createdWalkInToken.token_num}</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Name:</span>
                  <span className="font-black text-[#1A120B] text-base sm:text-lg font-serif">{createdWalkInToken.patient_name}</span>
                </div>
                {createdWalkInToken.address && (
                  <div className="flex justify-between items-start gap-2">
                    <span className="shrink-0 text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Address:</span>
                    <span className="font-black text-sm sm:text-base text-[#1A120B] text-right break-words">{createdWalkInToken.address}</span>
                  </div>
                )}
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Mode:</span>
                  <span className="font-black text-sm sm:text-base text-[#1A120B]">Walk-In Visit</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Token Issued Date &amp; Time:</span>
                  <span className="text-sm sm:text-base text-[#1A120B] font-mono font-black">
                    {clinicDate} • {formatClinicTime(createdWalkInToken.time)}
                  </span>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-dashed border-[#D8C5AD] text-center text-[11px] sm:text-xs text-[#5C4D3E] font-bold italic">
                Please wait comfortably until your number is called.
              </div>
            </div>

            <div className="pt-1.5 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-5 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs font-bold transition flex items-center gap-2 border border-[#E9DFD1]"
              >
                <Printer className="w-4 h-4 text-[#A8835A]" />
                Print Slip
              </button>
              <button
                type="button"
                onClick={closeWalkInModal}
                className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] text-xs font-bold transition shadow-md"
              >
                Done & Return
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 sm:p-6 bg-[#FFFFFF] rounded-2xl border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative">
            <ModalCloseButton
              onClick={closeWalkInModal}
              className="absolute right-3.5 top-3.5"
            />

            {/* Header: Aesthetic Clinic Branding (Matching Slip Card Header) */}
            <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
              <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                {clinicSettings?.clinic_name || "Glow Derm"}
              </h5>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
              </p>
              <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{clinicDate}</p>
            </div>

            {/* Form Body: Matching Slip Card Style */}
            <form onSubmit={handleQuickBookWalkIn}>
              <div className="py-2.5 space-y-3.5 max-w-[350px] mx-auto w-full">
                {/* Next In Line Token (Matching Slip Number Display) */}
                <div className="text-center py-2 bg-[#FAF7F2] rounded-2xl border-2 border-solid border-[#8C6843] dark:border-[#D4AF37]">
                  <span className="text-xs sm:text-sm font-black uppercase tracking-widest text-[#8C6843] dark:text-[#E5C158] block mb-0.5">
                    Next In Line Token
                  </span>
                  <span className="text-3xl sm:text-4xl font-mono font-black text-[#1A120B] tracking-widest block py-0.5">
                    {nextEstimatedToken}
                  </span>
                </div>

                {/* Patient Name Input with Voice */}
                <div className="border-t border-dashed border-[#D8C5AD] pt-3">
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Patient Name
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Enter or speak patient name"
                      value={patientName}
                      onChange={(e) => setPatientName(e.target.value)}
                      className="flex-1 min-w-0 h-10 px-4 py-2 rounded-xl bg-[#FAF7F2] border-2 border-[#BCA58C] text-[#1A120B] placeholder-soft focus:outline-none focus:border-[#8C6843] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                    />
                    <VoiceInputButton
                      label="patient name"
                      latinOutput
                      onTranscript={(text) => setPatientName(text)}
                      onError={(message) => error("Voice Input", message)}
                    />
                  </div>
                  <p className="mt-1 ml-3 text-[10px] font-semibold text-[#8C7A6B] dark:text-[#64748B]">
                    Tap the mic and speak in Urdu or English
                  </p>
                </div>

                {/* Address Input with Voice */}
                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Address
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Enter or speak patient address"
                      value={patientAddress}
                      onChange={(e) => setPatientAddress(e.target.value)}
                      className="flex-1 min-w-0 h-10 px-4 py-2 rounded-xl bg-[#FAF7F2] border-2 border-[#BCA58C] text-[#1A120B] placeholder-soft focus:outline-none focus:border-[#8C6843] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                    />
                    <VoiceInputButton
                      label="patient address"
                      latinOutput
                      onTranscript={(text) => setPatientAddress(text)}
                      onError={(message) => error("Voice Input", message)}
                    />
                  </div>
                </div>

              </div>

              {/* Footer: Cancel & Issue Token */}
              <div className="mt-4 pt-3.5 border-t border-dashed border-[#D8C5AD] flex items-center justify-center gap-5">
                <button
                  type="button"
                  onClick={closeWalkInModal}
                  className="px-6 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs font-bold transition border border-[#E9DFD1]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingWalkIn}
                  className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] font-bold text-xs shadow-md transition flex items-center gap-2.5 disabled:opacity-50 border border-[#2B1E14]"
                >
                  <Ticket className="w-4 h-4 text-[#D8C5AD]" />
                  {isSubmittingWalkIn ? "Issuing..." : "Issue Token"}
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      {/* Modal 2: Procedure Patient */}
      <Modal
        isOpen={isProcedureModalOpen}
        onClose={() => {
          setCreatedProcedureToken(null);
          setIsProcedureModalOpen(false);
        }}
        hideDefaultHeader={true}
        maxWidth="md"
      >
        {createdProcedureToken ? (
          <div className="p-5 text-center py-4 space-y-3 relative">
            <ModalCloseButton
              onClick={() => {
                setCreatedProcedureToken(null);
                setIsProcedureModalOpen(false);
              }}
              className="absolute right-3.5 top-3.5"
            />
            <div className="slip-success-icon w-10 h-10 rounded-2xl mx-auto flex items-center justify-center border shadow-xs">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-xl font-serif font-black text-[#1A120B]">Procedure Token Issued</h4>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">Procedure patient added to the doctor queue.</p>
            </div>

            <div
              id="printable-slip"
              className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative"
            >
              <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
                <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                  {clinicSettings?.clinic_name || "Glow Derm"}
                </h5>
                <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                  {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
                </p>
                <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{clinicDate}</p>
                <div className="slip-status-pill inline-block mt-1 px-3 py-0.5 rounded-full text-[11px] font-black border">
                  Status: In Doctor Queue
                </div>
              </div>

              <div className="border-t border-dashed border-[#D8C5AD] mt-3 pt-3 space-y-2.5 text-xs">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Token Number:</span>
                  <span className="inline-flex items-center justify-center rounded-lg border-2 border-[#8C6843] px-2.5 py-0.5 font-black font-mono text-base sm:text-lg text-[#1A120B] tracking-wider">{createdProcedureToken.token_num}</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Name:</span>
                  <span className="font-black text-[#1A120B] text-base sm:text-lg font-serif">{createdProcedureToken.patient_name}</span>
                </div>
                {createdProcedureToken.address && (
                  <div className="flex justify-between items-start gap-2">
                    <span className="shrink-0 text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Address:</span>
                    <span className="font-black text-sm sm:text-base text-[#1A120B] text-right break-words">{createdProcedureToken.address}</span>
                  </div>
                )}
                {createdProcedureToken.service_name && (
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Procedure:</span>
                    <span className="font-black text-sm sm:text-base text-[#1A120B]">{createdProcedureToken.service_name}</span>
                  </div>
                )}
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Mode:</span>
                  <span className="font-black text-sm sm:text-base text-[#1A120B]">Walk-In Procedure</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Token Issued Date &amp; Time:</span>
                  <span className="text-sm sm:text-base text-[#1A120B] font-mono font-black">
                    {clinicDate} • {formatClinicTime(createdProcedureToken.time)}
                  </span>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-dashed border-[#D8C5AD] text-center text-[11px] sm:text-xs text-[#5C4D3E] font-bold italic">
                Please wait comfortably until your number is called.
              </div>
            </div>

            <div className="pt-1.5 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-5 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs font-bold transition flex items-center gap-2 border border-[#E9DFD1]"
              >
                <Printer className="w-4 h-4 text-[#A8835A]" />
                Print Slip
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatedProcedureToken(null);
                  setIsProcedureModalOpen(false);
                }}
                className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] text-xs font-bold transition shadow-md"
              >
                Done &amp; Return
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 sm:p-6 bg-[#FFFFFF] rounded-2xl border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative">
            <ModalCloseButton
              onClick={() => setIsProcedureModalOpen(false)}
              className="absolute right-3.5 top-3.5"
            />

            <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
              <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                {clinicSettings?.clinic_name || "Glow Derm"}
              </h5>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
              </p>
              <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{clinicDate}</p>
            </div>

            <form onSubmit={handleQuickBookProcedure}>
              <div className="py-2.5 space-y-3.5 max-w-[350px] mx-auto w-full">
                <div className="text-center py-2 bg-[#FAF7F2] rounded-2xl border-2 border-solid border-[#8C6843] dark:border-[#D4AF37]">
                  <span className="text-xs sm:text-sm font-black uppercase tracking-widest text-[#8C6843] dark:text-[#E5C158] block mb-0.5">
                    Next In Line Token
                  </span>
                  <span className="text-3xl sm:text-4xl font-mono font-black text-[#1A120B] tracking-widest block py-0.5">
                    {nextEstimatedProcedureToken}
                  </span>
                </div>

                <div className="border-t border-dashed border-[#D8C5AD] pt-3">
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Patient Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Enter patient name"
                    value={procedureName}
                    onChange={(e) => setProcedureName(e.target.value)}
                    className="w-full h-10 px-4 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                  />
                </div>

                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Address <span className="font-semibold text-xs opacity-70">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Enter patient address (optional)"
                    value={procedureAddress}
                    onChange={(e) => setProcedureAddress(e.target.value)}
                    className="w-full h-10 px-4 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                  />
                </div>

                <div>
                  <div className="mb-1.5 ml-3 mr-1">
                    <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158]">
                      Procedure / Treatment
                    </label>
                  </div>
                  <div className="relative">
                    <select
                      required
                      value={procedureServiceId}
                      onChange={(e) => setProcedureServiceId(e.target.value)}
                      className="w-full h-10 pl-4 pr-10 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs appearance-none cursor-pointer"
                    >
                      <option value="">Select Procedure</option>
                      {canonicalServices.map((svc) => (
                        <option key={svc.id} value={svc.id}>
                          {svc.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-[#8C6843] dark:text-[#E5C158] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3.5 border-t border-dashed border-[#D8C5AD] flex items-center justify-center gap-5">
                <button
                  type="button"
                  onClick={() => setIsProcedureModalOpen(false)}
                  className="px-6 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs font-bold transition border border-[#E9DFD1]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingProcedure}
                  className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] font-bold text-xs shadow-md transition flex items-center gap-2.5 disabled:opacity-50 border border-[#2B1E14]"
                >
                  <Sparkles className="w-4 h-4 text-[#D8C5AD]" />
                  <span>{isSubmittingProcedure ? "Issuing..." : "Issue Procedure Token"}</span>
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      {/* Modal 3: Book Call / Phone Appointment */}
      {/* Modal 3: Book Call / Phone Appointment */}
      <Modal
        isOpen={isCallModalOpen}
        onClose={() => {
          setCreatedCallReservation(null);
          setIsCallModalOpen(false);
        }}
        hideDefaultHeader={true}
        maxWidth="md"
      >
        {createdCallReservation ? (
          <div className="p-5 text-center py-4 space-y-3 relative">
            <ModalCloseButton
              onClick={() => {
                setCreatedCallReservation(null);
                setIsCallModalOpen(false);
              }}
              className="absolute right-3.5 top-3.5"
            />
            <div className="slip-success-icon w-10 h-10 rounded-2xl mx-auto flex items-center justify-center border shadow-xs">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-xl font-serif font-black text-[#1A120B]">Phone Slot Reserved</h4>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">Appointment reserved successfully.</p>
            </div>

            {/* Aesthetic Confirmation Slip Card */}
            <div className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative">
              <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
                <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                  {clinicSettings?.clinic_name || "Glow Derm"}
                </h5>
                <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                  {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
                </p>
                <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{createdCallReservation.date}</p>
                <div className="slip-status-pill inline-block mt-1 px-3 py-0.5 rounded-full text-[11px] font-black border">
                  Status: Awaiting Physical Arrival
                </div>
              </div>

              <div className="border-t border-dashed border-[#D8C5AD] mt-3 pt-3 space-y-2.5 text-xs">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Name:</span>
                  <span className="font-black text-[#1A120B] text-base sm:text-lg font-serif">{createdCallReservation.patient_name}</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Phone Number:</span>
                  <span className="font-black font-mono text-sm sm:text-base text-[#1A120B]">{createdCallReservation.phone}</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Patient Mode:</span>
                  <span
                    className={`font-black text-sm sm:text-base ${
                      createdCallReservation.is_online ? "text-[#047857]" : "text-[#1A120B]"
                    }`}
                  >
                    {createdCallReservation.is_online ? "Online Patient" : "In-Clinic Visit"}
                  </span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Booking Session:</span>
                  <span className="font-black text-sm sm:text-base text-[#1A120B]">
                    {SHIFT_LABELS[createdCallReservation.shift]}
                  </span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-xs sm:text-sm text-[#8C6843] dark:text-[#E5C158] font-black">Reserved Date &amp; Time:</span>
                  <span className="text-sm sm:text-base text-[#1A120B] font-mono font-black">
                    {createdCallReservation.date} • {formatClinicTime(createdCallReservation.time)}
                  </span>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-dashed border-[#D8C5AD] text-center text-[11px] sm:text-xs text-[#5C4D3E] font-bold italic">
                When patient physically arrives, click <strong className="text-[#1A120B]">&quot;Arrived (Give Token)&quot;</strong> in the register.
              </div>
            </div>

            <div className="pt-1.5 flex justify-center">
              <button
                type="button"
                onClick={() => {
                  setCreatedCallReservation(null);
                  setIsCallModalOpen(false);
                }}
                className="px-7 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] text-xs font-bold transition shadow-md"
              >
                Done & Return
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 sm:p-6 bg-[#FFFFFF] rounded-2xl border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative">
            <ModalCloseButton
              onClick={() => setIsCallModalOpen(false)}
              className="absolute right-3.5 top-3.5"
            />

            {/* Header: Aesthetic Clinic Branding (Matching Walk-in Card Header) */}
            <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
              <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
                {clinicSettings?.clinic_name || "Glow Derm"}
              </h5>
              <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
                {clinicSettings?.tagline || "Expert Laser and Skin Clinic"}
              </p>
              <p className="text-xs sm:text-sm text-[#1A120B] font-mono font-black mt-1">{callDate || clinicDate}</p>
            </div>

            {/* Form Body: Matching Walk-in Card Style */}
            <form onSubmit={handleBookCallAppointment}>
              <div className="py-2.5 space-y-3.5 max-w-[350px] mx-auto w-full">
                {/* Patient Name Input */}
                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Patient Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Enter patient name"
                    value={callName}
                    onChange={(e) => setCallName(e.target.value)}
                    className="w-full h-11 px-4 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs"
                  />
                </div>

                {/* Phone Number Input */}
                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Phone Number <span className="font-semibold text-xs opacity-70">(Optional)</span>
                  </label>
                  <input
                    type="tel"
                    placeholder="Enter phone number (optional)"
                    value={callPhone}
                    onChange={(e) => setCallPhone(e.target.value)}
                    className="w-full h-11 px-4 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] placeholder-soft focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold font-mono transition shadow-2xs"
                  />
                </div>

                {/* Patient Mode: Online vs In-Clinic */}
                <div>
                  <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                    Patient Mode
                  </label>
                  <div className="relative">
                    <select
                      value={callIsOnline ? "online" : "offline"}
                      onChange={(e) => setCallIsOnline(e.target.value === "online")}
                      className="w-full h-11 pl-4 pr-10 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 text-sm sm:text-base font-semibold transition shadow-2xs appearance-none cursor-pointer"
                    >
                      <option value="offline">In-Clinic Visit (Offline)</option>
                      <option value="online">Online Patient (Video / Photo)</option>
                    </select>
                    <Globe className="w-4 h-4 text-[#8C6843] dark:text-[#E5C158] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {callIsOnline && (
                    <p className="text-[11px] sm:text-xs text-[#047857] dark:text-[#34D399] font-bold mt-1 ml-1">
                      This patient will appear in the Doctor&apos;s Online section.
                    </p>
                  )}
                </div>

                {/* Booking Session */}
                <div>
                  <div className="flex items-center justify-between mb-1.5 ml-3 mr-1">
                    <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158]">
                      Booking Session
                    </label>
                    <span className="font-mono font-black text-xs text-[#1A120B] bg-[#F4EFE6] px-2.5 py-0.5 rounded-lg border border-[#D8C5AD] shadow-2xs">
                      {SHIFT_LABELS[callShift]}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {(["morning", "evening"] as ClinicShift[]).map((shift) => (
                      <button
                        key={shift}
                        type="button"
                        onClick={() => setCallShift(shift)}
                        className={`h-11 rounded-xl border-2 font-bold text-sm transition ${
                          callShift === shift
                            ? "bg-[#1E1915] text-[#FAF7F2] border-[#2B1E14] shadow-sm"
                            : "bg-[#FAF7F2] text-[#8C6843] border-[#BCA58C] hover:bg-[#F4EFE6]"
                        }`}
                      >
                        {SHIFT_LABELS[shift]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Appointment Date & Time (single combined field) */}
                <div className="pt-2.5 border-t border-dashed border-[#D8C5AD]">
                  <div className="flex items-center justify-between mb-1.5 ml-3 mr-1">
                    <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158]">
                      Appointment Date &amp; Time
                    </label>
                    <span className="font-mono font-black text-xs sm:text-sm text-[#1A120B] bg-[#F4EFE6] px-2.5 py-0.5 rounded-lg border border-[#D8C5AD] shadow-2xs">
                      {formatClinicTime(callTime)}
                    </span>
                  </div>

                  <div className="relative">
                    <Calendar className="w-5 h-5 text-[#A8835A] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                    <input
                      type="datetime-local"
                      required
                      value={`${callDate}T${callTime}`}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (!value) return;
                        const [datePart, timePart] = value.split("T");
                        if (datePart) setCallDate(datePart);
                        if (timePart) setCallTime(timePart.slice(0, 5));
                      }}
                      className="w-full h-11 pl-12 pr-4 py-2 rounded-xl bg-[#FFFFFF] border-2 border-[#BCA58C] dark:border-[#2D3E58] text-[#1A120B] dark:text-[#FAF7F2] text-sm sm:text-base font-mono font-black focus:outline-none focus:border-[#8C6843] dark:focus:border-[#E5C158] focus:bg-[#FFFFFF] focus:ring-2 focus:ring-[#8C6843]/20 shadow-2xs [color-scheme:light] dark:[color-scheme:dark]"
                      title="Select or type appointment date and time"
                    />
                  </div>
                </div>
              </div>

              {/* Footer: Cancel & Reserve Appointment */}
              <div className="mt-4 pt-3.5 border-t border-dashed border-[#D8C5AD] flex items-center justify-center gap-5">
                <button
                  type="button"
                  onClick={() => setIsCallModalOpen(false)}
                  className="px-6 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs sm:text-sm font-bold transition border border-[#D8C5AD]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingCall}
                  className="px-6 py-2.5 rounded-xl bg-[#1E1915] hover:bg-[#382C22] text-[#FAF7F2] font-bold text-xs sm:text-sm shadow-md transition flex items-center gap-2.5 disabled:opacity-50 border border-[#2B1E14]"
                >
                  <Calendar className="w-4 h-4 text-[#D8C5AD]" />
                  <span>{isSubmittingCall ? "Reserving..." : "Reserve Appointment"}</span>
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      {/* Modal 3: Start Clinic Session */}
      <Modal
        isOpen={isSessionModalOpen}
        onClose={() => setIsSessionModalOpen(false)}
        hideDefaultHeader={true}
        maxWidth="md"
      >
        <div className="p-5 sm:p-6 bg-[#FFFFFF] rounded-2xl border-2 border-[#D8C5AD] text-left max-w-md mx-auto shadow-xl relative">
          <ModalCloseButton
            onClick={() => setIsSessionModalOpen(false)}
            className="absolute right-3.5 top-3.5"
          />

          <div className="text-center border-b border-dashed border-[#D8C5AD] pb-2.5">
            <h5 className="font-serif font-black text-base tracking-wider text-[#1A120B] uppercase">
              {clinicSettings?.clinic_name || "Glow Derm"}
            </h5>
            <p className="text-sm text-[#8C6843] dark:text-[#E5C158] font-bold mt-0.5">
              Start Clinic Session
            </p>
          </div>

          <form onSubmit={handleStartSession}>
            <div className="py-3 space-y-3.5 max-w-[350px] mx-auto w-full">
              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Session
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(["morning", "evening"] as ClinicShift[]).map((shift) => (
                    <button
                      key={shift}
                      type="button"
                      onClick={() => setSessionShift(shift)}
                      className={`h-11 rounded-xl border-2 font-bold text-sm transition ${
                        sessionShift === shift
                          ? "bg-[#1E1915] text-[#FAF7F2] border-[#2B1E14] shadow-sm"
                          : "bg-[#FAF7F2] text-[#8C6843] border-[#BCA58C] hover:bg-[#F4EFE6]"
                      }`}
                    >
                      {SHIFT_LABELS[shift]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Session Date
                </label>
                <div className="relative">
                  <Calendar className="w-4 h-4 text-[#FAF7F2] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="date"
                    required
                    value={sessionDate}
                    onChange={(e) => setSessionDate(e.target.value)}
                    className="w-full h-11 pl-11 pr-4 rounded-xl bg-[#1E1915] border-2 border-[#8C6843] text-[#FAF7F2] focus:outline-none focus:border-[#D4AF37] focus:bg-[#241E18] focus:ring-2 focus:ring-[#D4AF37]/30 text-sm font-mono font-bold transition shadow-2xs [color-scheme:dark]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm sm:text-base font-bold text-[#8C6843] dark:text-[#E5C158] mb-1.5 ml-3">
                  Start Time
                </label>
                <div className="relative">
                  <Clock className="w-4 h-4 text-[#FAF7F2] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="time"
                    required
                    value={sessionTime}
                    onChange={(e) => setSessionTime(e.target.value)}
                    className="w-full h-11 pl-11 pr-4 rounded-xl bg-[#1E1915] border-2 border-[#8C6843] text-[#FAF7F2] focus:outline-none focus:border-[#D4AF37] focus:bg-[#241E18] focus:ring-2 focus:ring-[#D4AF37]/30 text-sm font-mono font-bold transition shadow-2xs [color-scheme:dark]"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[#FAF7F2] border border-dashed border-[#D8C5AD] p-3 text-xs text-[#6B5E51] font-bold leading-relaxed">
                Tokens can only be issued after the session starts. {SHIFT_LABELS[sessionShift]} tokens will begin from{" "}
                <span className="font-mono font-black text-[#1A120B]">{getShiftTokenPrefix(sessionShift)}001</span>.
                {activeSession && (
                  <span className="block mt-1 text-[#B45309]">
                    Starting a new session will replace the currently active {SHIFT_LABELS[activeSession.shift]} session.
                  </span>
                )}
              </div>
            </div>

            <div className="mt-2 pt-3.5 border-t border-dashed border-[#D8C5AD] flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={() => setIsSessionModalOpen(false)}
                className="px-6 py-2.5 rounded-xl bg-[#F4EFE6] hover:bg-[#EAE1D3] text-[#4A3522] text-xs font-bold transition border border-[#E9DFD1]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isStartingSession}
                className="px-7 py-2.5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-[#FFFFFF] font-bold text-xs shadow-md transition flex items-center gap-2.5 disabled:opacity-50 border border-[#14532D]"
              >
                <Play className="w-4 h-4" />
                {isStartingSession ? "Starting..." : "Done"}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* Operator View Consultation Notes Modal */}
      <ConsultationModal
        appointment={selectedAppointmentForNotes}
        isOpen={isNotesModalOpen}
        onClose={() => {
          setIsNotesModalOpen(false);
          setSelectedAppointmentForNotes(null);
        }}
        readOnly={true}
      />
    </div>
  );
}


