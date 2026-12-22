import { createBrowserRouter, createMemoryRouter, type RouteObject, Navigate } from "react-router";
import { RouterProvider } from "react-router/dom";
import { AuthProvider, RequireAuth } from "./auth.js";
import { Shell } from "./views/Shell.js";
import { Landing } from "./views/Landing.js";
import { Login } from "./views/Login.js";
import Search from "./views/Search.js";
import { Desk } from "./views/Desk.js";
import { Reader } from "./views/Reader.js";
import { GraphAndSources } from "./views/GraphAndSources.js";
import { Library } from "./views/Library.js";
import { Collections } from "./views/Collections.js";
import { CollectionView } from "./views/CollectionView.js";
import { Discover } from "./views/Discover.js";
import { Privacy } from "./views/Privacy.js";
import { Account } from "./views/Account.js";
import { Placeholder } from "./views/Placeholder.js";
import { Empty } from "./components/States.js";

export const routes: RouteObject[] = [
  {
    Component: Shell,
    children: [
      { index: true, Component: Landing },
      { path: "login", Component: Login },
      { path: "privacy", Component: Privacy },
      {
        Component: RequireAuth,
        children: [
          { path: "home", Component: Desk },
          { path: "search", Component: Search },
          { path: "read/:docId", Component: Reader },
          { path: "graph", Component: GraphAndSources },
          { path: "sources", element: <Navigate to="/graph#sources" replace /> },
          { path: "library", Component: Library },
          { path: "collections", Component: Collections },
          { path: "collections/:id", Component: CollectionView },
          { path: "discover", Component: Discover },
          { path: "account", Component: Account },
        ],
      },
      { path: "*", element: <Empty>Page not found.</Empty> },
    ],
  },
];

export default function App({ router = createBrowserRouter(routes) }: { router?: ReturnType<typeof createMemoryRouter> }) {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
