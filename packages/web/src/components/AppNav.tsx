import { useEffect } from "react";
import { Link, NavLink, useLocation } from "../lib/router.js";
import { useAuth } from "../auth.js";
import { AccountMenu } from "./AccountMenu.js";
import { ThemeToggle } from "./ThemeToggle.js";
import { Logo } from "./Logo.js";
import { CommandMenu } from "./CommandMenu.js";

const TITLES: Record<string, string> = { home: "Desk", library: "Library", graph: "Graph", search: "Search", discover: "Find papers", collections: "Collections", account: "Account", privacy: "Privacy", login: "Sign in", read: "Reader" };

export function AppNav() {
  const { me } = useAuth();
  const user = me?.user;
  const { pathname } = useLocation();
  useEffect(() => {
    const name = TITLES[pathname.split("/")[1] ?? ""];
    document.title = name ? `${name} · Curate AI` : "Curate AI — Research hub";
  }, [pathname]);
  return (
    <nav className="nav" aria-label="Main">
      <a className="skip" href="#main">Skip to content</a>
      <Link className="brand" to={user ? "/home" : "/"}><Logo />Curate AI</Link>
      {user ? (
        <>
          <NavLink to="/home">Desk</NavLink>
          <NavLink to="/graph">Graph</NavLink>
        </>
      ) : (
        <NavLink to="/login">Sign in</NavLink>
      )}
      <ThemeToggle />
      <AccountMenu />
      {user && <CommandMenu />}
    </nav>
  );
}
