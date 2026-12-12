import { startFakeService } from "./fake-service";

// Starts listening late and answers slowly: the launcher must wait for it,
// and the shared shutdown must let its in-flight request finish first.
startFakeService("slow", { listenAfterMs: 300, responseDelayMs: 300 });
