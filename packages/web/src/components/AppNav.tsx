import { Link, NavLink } from "../lib/router.js";
import { useAuth } from "../auth.js";
import { AccountMenu } from "./AccountMenu.js";
import { ThemeToggle } from "./ThemeToggle.js";

export function AppNav() {
  const { me } = useAuth();
  const user = me?.user;
  return (
    <nav className="nav" aria-label="Main">
      <Link className="brand" to={user ? "/home" : "/"}>Curate AI</Link>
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
    </nav>
  );
}
