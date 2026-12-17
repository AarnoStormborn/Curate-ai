import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import App, { routes } from "./App.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");

const router = createBrowserRouter(routes);
createRoot(root).render(
  <StrictMode>
    <App router={router} />
  </StrictMode>,
);
