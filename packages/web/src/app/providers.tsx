"use client";
import { Suspense, type ReactNode } from "react";
import { AuthProvider } from "../auth.js";
import { AppNav } from "../components/AppNav.js";
import { Toasts } from "../components/Toasts.js";
import { Loading } from "../components/States.js";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <Suspense fallback={<Loading />}>
        <AppNav />
        <main className="page" id="main">{children}</main>
        <Toasts />
      </Suspense>
    </AuthProvider>
  );
}
