import { Link, NavLink } from "react-router";
import { useAuth } from "../auth.js";
import { ThemeToggle } from "./ThemeToggle.js";

export function AppNav() {
  const { me, logout } = useAuth();
  const user = me?.user;
  return (
    <nav className="nav" aria-label="Main">
      <Link className="brand" to={user ? "/home" : "/"}>Curate AI</Link>
      {user ? (
        <>
          <NavLink to="/home">Desk</NavLink>
          <NavLink to="/library">Library</NavLink>
          <NavLink to="/search">Search</NavLink>
          <NavLink to="/discover">Discover</NavLink>
          <NavLink to="/graph">Graph</NavLink>
          <NavLink to="/sources">Sources</NavLink>
          <NavLink to="/account">Account</NavLink>
          <button type="button" onClick={() => void logout()}>Sign out</button>
        </>
      ) : (
        <NavLink to="/login">Sign in</NavLink>
      )}
      <ThemeToggle />
    </nav>
  );
}
