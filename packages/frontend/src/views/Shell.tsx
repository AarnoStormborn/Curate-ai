import { Outlet } from "react-router";
import { AppNav } from "../components/AppNav.js";

export function Shell() {
  return (
    <>
      <AppNav />
      <main className="page"><Outlet /></main>
    </>
  );
}
