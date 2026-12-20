import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { HistoryPopup } from "./components/HistoryPopup";
import "./index.css";
import "./features.css";

const isHistoryPopup =
  new URLSearchParams(location.search).get("popup") === "history" ||
  window.__kirimsuPopup === "history";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isHistoryPopup ? <HistoryPopup /> : <App />}
  </StrictMode>,
);
