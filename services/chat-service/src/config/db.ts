import mongoose from "mongoose";
import { connectMongo, resolveMongoUri } from "../../../../packages/shared/lifecycle/mongo";

/** Connect chat-service to its own database; a missing or unreachable database stops the service. */
export const connectDB = async () => {
  try {
    await connectMongo(
      "chat-service",
      resolveMongoUri("MONGODB_URI", "MONGO_URI")?.uri,
      ["MONGODB_URI", "MONGO_URI"]
    );

    console.log("Chat Service MongoDB Connected");

    if (process.env.NODE_ENV !== "production") {
      await mongoose.connection.syncIndexes().catch((err) => {
        console.warn("[chat-service] Index sync warning:", err.message);
      });
    }
  } catch (error: any) {
    console.error("Chat Service MongoDB Connection Failed:", error?.message);
    process.exit(1);
  }
};
