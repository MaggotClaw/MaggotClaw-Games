import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./kit/fonts/fonts.css";
import "./kit/tokens.css";
import "./kit/theme.css";
import "./styles.css";
import { followThemeInWindow } from "./theme";

followThemeInWindow();

createRoot(document.getElementById("root")!).render(
  <StrictMode><App /></StrictMode>
);
