"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import {
  BookmarkCheck,
  Building2,
  ClipboardList,
  GraduationCap,
  LogOut,
  Search,
  ShieldCheck,
  User,
} from "lucide-react";
import SiteLink from "@/components/ui/SiteLink";
import {
  endSession,
  getStoredUser,
  setStoredUser,
  signOut,
  isAuthenticated,
  getRoleHomePath,
} from "@/lib/auth";
import { apiRequest } from "@/lib/api";
import type { UserProfile } from "@/lib/api";

function PortalShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [subscriptionMessage, setSubscriptionMessage] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verificationAttempt, setVerificationAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    if (!isAuthenticated()) {
      router.replace("/login");
      return;
    }

    const cached = getStoredUser();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUser(cached);
    setVerificationError(null);
    setLoading(true);

    const verifySession = async () => {
      // Re-validate against the server on every portal entry so direct links
      // cannot bypass pending/rejected/suspended account restrictions.
      const res = await apiRequest<UserProfile>("auth/me");

      if (cancelled) return;

      if (!res.success || !res.data) {
        if (res.code === "SUBSCRIPTION_INACTIVE") {
          setSubscriptionMessage(
            res.error || "Your school subscription is not active."
          );
          setLoading(false);
          return;
        }

        // Only an explicit rejection of the token means the session is gone.
        // Network failures and temporary server/database errors must not log
        // a valid user out or they bounce back to /login after the spinner.
        if (res.status === 401) {
          endSession();
          router.replace("/login");
          return;
        }

        setVerificationError(
          res.error || "Unable to verify your session. Please try again."
        );
        setLoading(false);
        return;
      }

      setStoredUser(res.data);
      setUser(res.data);
      setVerificationError(null);
      setLoading(false);
    };

    void verifySession();

    return () => {
      cancelled = true;
    };
  }, [router, verificationAttempt]);

  const handleSignOut = async () => {
    await signOut();
    window.location.replace("/login");
  };

  const primaryMembership = user?.memberships?.[0];
  const schoolName = primaryMembership?.school.name || "School Portal";
  const schoolId = primaryMembership?.school.schoolId;
  const schoolStatus = primaryMembership?.school.status;
  const isUserBlocked = !!user && user.status !== "ACTIVE";
  const isSchoolBlocked =
    user?.globalRole === "SCHOOL_STAFF" &&
    !!schoolStatus &&
    schoolStatus !== "APPROVED";
  const roleHome = getRoleHomePath(user?.globalRole);

  useEffect(() => {
    if (
      loading ||
      verificationError ||
      subscriptionMessage ||
      !user ||
      isUserBlocked ||
      isSchoolBlocked ||
      !pathname
    ) {
      return;
    }

    const allowedPaths =
      user.globalRole === "SCHOOL_STAFF"
        ? [
            "/portal/dashboard",
            "/portal/search",
            "/portal/prospects",
            "/portal/records",
            "/portal/athletes",
            "/portal/school",
          ]
        : [roleHome];
    const isAllowed = allowedPaths.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`)
    );

    if (!isAllowed) {
      router.replace(roleHome);
    }
  }, [
    loading,
    verificationError,
    subscriptionMessage,
    user,
    pathname,
    router,
    isUserBlocked,
    isSchoolBlocked,
    roleHome,
  ]);

  if (loading) {
    return <PortalLoading />;
  }

  if (verificationError) {
    return (
      <div className="min-h-screen bg-[#f4f7fc] flex items-center justify-center p-6">
        <div className="bg-white max-w-md w-full rounded-2xl border border-amber-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#102341]">
            Could Not Verify Your Session
          </h1>
          <p className="text-xs text-[#65748a] leading-relaxed">
            {verificationError}
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={() => setVerificationAttempt((attempt) => attempt + 1)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#102341] hover:bg-[#1b3556] text-white text-xs font-bold cursor-pointer"
            >
              Try Again
            </button>
            <button
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-slate-200 bg-white text-[#102341] text-xs font-bold cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (subscriptionMessage) {
    return (
      <div className="min-h-screen bg-[#f4f7fc] flex items-center justify-center p-6">
        <div className="bg-white max-w-md w-full rounded-2xl border border-amber-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#102341]">
            Portal Access Unavailable
          </h1>
          <p className="text-xs text-[#65748a] leading-relaxed">
            {subscriptionMessage}
          </p>
          <button
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#102341] hover:bg-[#1b3556] text-white text-xs font-bold cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  if (isUserBlocked || isSchoolBlocked) {
    return (
      <div className="min-h-screen bg-[#f4f7fc] flex items-center justify-center p-6">
        <div className="bg-white max-w-md w-full rounded-2xl border border-amber-200 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#102341]">
            Portal Access Unavailable
          </h1>
          <p className="text-xs text-[#65748a] leading-relaxed">
            {user?.status === "PENDING" &&
              "Your student-athlete account is awaiting school approval. Portal access unlocks after your school verifies you."}
            {user?.status === "INACTIVE" &&
              "Your account is inactive and cannot access the recruiting portal. Please contact your school administrator."}
            {user?.status === "SUSPENDED" &&
              "Your account has been suspended and cannot access the recruiting portal. Please contact institutional support."}
            {!isUserBlocked && schoolStatus === "PENDING" &&
              "Your school registration is awaiting Platform Admin approval."}
            {!isUserBlocked && schoolStatus === "SUSPENDED" &&
              "Your school's portal access has been suspended. Please contact institutional support."}
            {!isUserBlocked && schoolStatus === "REJECTED" &&
              "Your school registration was not approved. Please contact institutional support."}
          </p>
          <button
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#102341] hover:bg-[#1b3556] text-white text-xs font-bold cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  const isSchoolStaff = user?.globalRole === "SCHOOL_STAFF";
  const isSchoolAdmin =
    isSchoolStaff && primaryMembership?.role === "SCHOOL_ADMIN";

  const navLinks = isSchoolStaff
    ? [
        {
          href: "/portal/search",
          label: "Talent Search",
          icon: Search,
        },
        {
          href: "/portal/prospects",
          label: "Prospects",
          icon: BookmarkCheck,
        },
        {
          href: "/portal/records",
          label: "Recruiting Records",
          icon: ClipboardList,
        },
        ...(isSchoolAdmin
          ? [
              {
                href: "/portal/athletes",
                label: "Athlete Roster",
                icon: GraduationCap,
              },
              {
                href: "/portal/school",
                label: "School Settings",
                icon: Building2,
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="min-h-screen bg-[#f4f7fc] flex flex-col">
      {/* ── Portal Top Bar ─────────────────────────────────────────── */}
      <header className="bg-white border-b border-slate-200/90 sticky top-0 z-40">
        {/* Row 1: Logo · User Info · Sign Out */}
        <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-3">
          {/* Logo + school identity */}
          <SiteLink href={roleHome} className="flex items-center gap-2.5 shrink-0 min-w-0">
            <span className="text-xl font-black tracking-tighter text-[#102341] leading-none">
              MVP<span className="text-blue-600 text-sm">↗</span>
            </span>
            <span className="hidden xs:inline-flex flex-col border-l border-slate-200 pl-2.5 min-w-0">
              <span className="text-xs font-bold text-[#102341] leading-tight truncate max-w-[160px] sm:max-w-[220px]">
                {schoolName}
              </span>
              <span className="text-[9px] font-mono text-slate-500 font-semibold tracking-widest leading-tight">
                {schoolId || "PORTAL"}
              </span>
            </span>
          </SiteLink>

          {/* Right side: user pill + sign out */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* User identity pill */}
            <div className="hidden sm:flex items-center gap-1.5 pl-2.5 pr-3 py-1.5 rounded-full bg-slate-50 border border-slate-200/80 max-w-[200px] lg:max-w-[260px] overflow-hidden">
              <User className="w-3.5 h-3.5 text-[#102341] shrink-0" />
              <span className="text-xs font-semibold text-[#102341] truncate leading-tight">
                {user?.firstName} {user?.lastName}
              </span>
              <span className="text-[9px] uppercase font-bold text-blue-600 tracking-wider shrink-0 whitespace-nowrap">
                {primaryMembership?.role?.replace("_", " ") || user?.globalRole}
              </span>
            </div>

            <button
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-full border border-slate-200 bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-[#102341] transition-colors text-xs font-semibold cursor-pointer whitespace-nowrap"
              title="Sign out of portal"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>

        {/* Row 2: Nav links — full-width scrollable strip */}
        {navLinks.length > 0 && (
          <div className="border-t border-slate-100 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <nav
              className="flex items-center gap-1 px-4 sm:px-6 py-2 w-max min-w-full"
              aria-label="Portal navigation"
            >
              {navLinks.map((item) => {
                const active =
                  pathname === item.href ||
                  (item.href !== "/portal/dashboard" &&
                    pathname?.startsWith(item.href + "/"));

                return (
                  <SiteLink
                    key={item.href}
                    href={item.href}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                      active
                        ? "bg-[#102341] text-white shadow-sm font-bold"
                        : "text-slate-600 hover:text-[#102341] hover:bg-slate-100"
                    }`}
                  >
                    <item.icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? "text-blue-300" : "text-slate-400"
                      }`}
                    />
                    {item.label}
                  </SiteLink>
                );
              })}
            </nav>
          </div>
        )}
      </header>

      <main className="flex-1 px-[5%] py-8 max-w-7xl mx-auto w-full">
        {children}
      </main>

      <footer className="px-[5%] py-4 bg-white border-t border-slate-200/80 text-center text-xs text-[#65748a]">
        The Recruiting Standard MVP 4.18 · Institutional Data Isolation Enforced
      </footer>
    </div>
  );
}

function PortalLoading() {
  return (
    <div className="min-h-screen bg-[#f4f7fc] flex items-center justify-center p-6">
      <div className="text-center space-y-3">
        <div className="w-8 h-8 border-2 border-[#102341] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-xs font-semibold text-[#65748a] tracking-wide">
          Loading Recruiting Portal...
        </p>
      </div>
    </div>
  );
}

export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<PortalLoading />}>
      <PortalShell>{children}</PortalShell>
    </Suspense>
  );
}
