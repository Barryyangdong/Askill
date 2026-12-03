import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { router } from "./verticals/finance/router";
import { PRODUCT_NAME } from "./verticals/finance/lib/brand";
import { QueryProvider } from "./verticals/finance/lib/query/Provider";

document.title = PRODUCT_NAME;
const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
createRoot(root).render(<StrictMode><QueryProvider><RouterProvider router={router} /></QueryProvider></StrictMode>);
