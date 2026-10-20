import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { initToken } from "./api/token";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");

initToken();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
