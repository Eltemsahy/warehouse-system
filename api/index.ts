import express from "express";
import { buildApp } from "../apps/api/src/app.js";

const { app } = buildApp();

// Vercel rewrites /api/* to this function while preserving the original request URL; mounting on
// /api strips the prefix so routes and access-rules match local dev and Docker verbatim.
const vercelApp = express();
vercelApp.use("/api", app);

export default vercelApp;
