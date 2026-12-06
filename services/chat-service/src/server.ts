import dotenv from "dotenv";
dotenv.config();

import { assertRequiredSecrets } from "../../../packages/shared/config/secrets";

/*
 * Validate security-critical configuration BEFORE anything else is wired up.
 * Fails closed with the variable NAME only -- never the value.
 * INTERNAL_SERVICE_TOKEN: workspace-service tells chat-service when a member
 * is removed (Phase 7, live updates).
 */
assertRequiredSecrets("chat-service", ["JWT_ACCESS_SECRET", "INTERNAL_SERVICE_TOKEN"]);

import app from "./app";
import { connectDB } from "./config/db";
import { disconnectMongo } from "../../../packages/shared/lifecycle/mongo";
import { registerGracefulShutdown } from "../../../packages/shared/lifecycle/shutdown";
import { startHttpServer } from "../../../packages/shared/lifecycle/listen";
import { attachRealtime, closeRealtime } from "./realtime/realtime";

const PORT = process.env.PORT || 5007;

const startServer = async () => {
  await connectDB();

  // HOST (default 127.0.0.1); exits 1 if the port cannot be bound (SEC-004, RT-002).
  const server = startHttpServer(app, { serviceName: "Chat Service", port: PORT });
  // Live updates on the same port (path /socket.io), Phase 7 PR 2.
  attachRealtime(server);

  registerGracefulShutdown({
    serviceName: "chat-service",
    server,
    // WebSockets first: upgraded connections would otherwise hold server.close() open.
    beforeServerClose: closeRealtime,
    steps: [{ name: "mongodb", close: disconnectMongo }],
  });
};

startServer();
