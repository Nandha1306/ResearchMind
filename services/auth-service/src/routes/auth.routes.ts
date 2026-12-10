import { Router } from "express";
import { register, login, refresh, logout } from "../controllers/auth.controller";

import { me } from "../controllers/auth.controller";
import { authenticate } from "../middlewares/auth.middleware";
import { validate } from "../../../../packages/validation/validation";
import { registerSchema, loginSchema } from "../../../../packages/validation/schemas/auth.schema";

const router = Router();

/** Register a new user. */
router.post(
  "/register",
  validate(registerSchema),
  register
);
/** Authenticate an existing user. */
router.post(
  "/login",
  validate(loginSchema),
  login
);
/** Rotate the session (refresh token from its httpOnly cookie). */
router.post("/refresh", refresh);
/** Get currently authenticated user. */
router.get("/me", authenticate, me);
/** Sign out: revoke the refresh token in the caller's cookie and clear the cookies. */
router.post("/logout", logout);

export default router;