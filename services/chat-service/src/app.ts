import express from "express";
import helmet from "helmet";
import morgan from "morgan";

import { errorMiddleware, notFoundHandler } from "../../../packages/shared/errors/error.middleware";
import { ACCESS_LOG_FORMAT } from "../../../packages/shared/http/access-log";
import { createHealthHandler } from "../../../packages/shared/health/healthCheck";

import chatRoutes from "./routes/chat.routes";
import internalRoutes from "./routes/internal.routes";

const app = express();

// No CORS here (SEC-015): browsers only call the gateway, which applies the allow-list.
app.use(helmet());
app.use(express.json());
app.use(morgan(ACCESS_LOG_FORMAT));

// 503 while MongoDB is unavailable.
app.get("/health", createHealthHandler("chat-service"));

app.use("/api/chat", chatRoutes);
// Service-to-service (X-Internal-Token); the gateway does not route /internal.
app.use("/internal", internalRoutes);

// Unmatched routes get a JSON 404 (after every route).
app.use(notFoundHandler);
app.use(errorMiddleware);

export default app;
