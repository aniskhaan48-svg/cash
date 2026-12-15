"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";

const isAllowed = (role, pathname) => {
  if (pathname === "/" || pathname === "/login") return true;
  if (pathname === "/dashboard") return true;
  if (role === "CEO") return true;

  if (role === "MANAGER") {
    return !pathname.startsWith("/users");
  }

  if (role === "ACCOUNTANT") {
    return (
      pathname.startsWith("/transactions") ||
      pathname.startsWith("/reports") ||
      pathname.startsWith("/cashbox-statement") ||
      pathname.startsWith("/treasury") ||
      pathname === "/payroll"
    );
  }

  if (role === "STORE_KEEPER") {
    return pathname.startsWith("/inventory");
  }

  return false;
};

const RoleContext = createContext("");
export const useSessionRole = () => useContext(RoleContext);

function subscribe(listener) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function readRole() {
  try {
    if (!localStorage.getItem("token")) return "";
    return JSON.parse(localStorage.getItem("user") || "{}")?.role || "";
  } catch {
    return "";
  }
}

export default function AccessGate({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const role = useSyncExternalStore(subscribe, readRole, () => null);
  const publicPage = pathname === "/" || pathname === "/login";
  const allowed = publicPage || (role && isAllowed(role, pathname));

  useEffect(() => {
    if (role !== null && !allowed) router.replace(role ? "/dashboard" : "/login");
  }, [allowed, role, router]);

  if (!allowed) return <div className="cb-loading">جاري التحقق من الصلاحية...</div>;
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}
