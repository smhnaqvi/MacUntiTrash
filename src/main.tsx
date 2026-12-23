import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import "./home.css";
import AccountView from "./AccountView";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AccountView>
      <App />
    </AccountView>
  </React.StrictMode>
);
