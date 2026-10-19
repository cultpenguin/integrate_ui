import React from "react";
import { createRoot } from "react-dom/client";
import { CustomApp } from "./custom.jsx";
import prior from "../schemas/prior_model_layered.json";
import rej from "../schemas/integrate_rejection.json";
import plot from "../schemas/plot_profile.json";
const specs = { prior, rej, plot };
for (const [k, s] of Object.entries(specs)) createRoot(document.getElementById(k)).render(<CustomApp schema={s} />);
