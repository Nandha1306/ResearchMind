export interface User {
  id: string;
  name: string;
  email: string;
}

/** Sign-in and registration answer with the user; the tokens arrive as httpOnly cookies. */
export interface AuthData {
  user: User;
}

export interface AuthResponse {
  success: boolean;
  data: AuthData;
}

export interface UserResponse {
  success: boolean;
  data: User;
}

export type LoginPayload = Pick<User, "email"> & { password: string };
export type RegisterPayload = Pick<User, "name" | "email"> & { password: string };

