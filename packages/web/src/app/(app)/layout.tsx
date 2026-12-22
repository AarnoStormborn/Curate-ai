"use client";
import type { ReactNode } from "react";
import { RequireAuth } from "../../auth.js";

export default function SignedIn({ children }: { children: ReactNode }) {
  return <RequireAuth>{children}</RequireAuth>;
}
