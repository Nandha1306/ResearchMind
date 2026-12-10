import React, { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { postLoginDestination } from "../../utils/navigation";
import { Mail, Lock, Eye, EyeOff, AlertCircle, Loader2 } from "lucide-react";
import { useAuthStore } from "../../store/auth.store";
import { authApi } from "../../api/auth.api";
import { loginSchema } from "../../lib/validations/auth.schema";
import type { LoginInput } from "../../lib/validations/auth.schema";

export const LoginForm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login: storeLogin } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  const onSubmit = async (data: LoginInput) => {
    setIsLoading(true);
    setApiError(null);
    try {
      const response = await authApi.login({
        email: data.email,
        password: data.password,
      });
      if (response.success && response.data) {
        // The session tokens arrived as httpOnly cookies; only the user is kept here.
        storeLogin(response.data.user);
        // Back to the protected page that required signing in, if any.
        navigate(postLoginDestination(location.state), { replace: true });
      } else {
        setApiError("Authentication failed. Invalid response structure.");
      }
    } catch (err: any) {
      console.error("Authentication request failed:", err?.message);
      setApiError(
        err.response?.data?.message || err.message || "Something went wrong. Please check your credentials."
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="w-full">
      <h1 className="font-display text-[40px] leading-none text-text-primary">Sign in</h1>
      <p className="mt-3 text-[13.5px] text-text-secondary">
        New here?{" "}
        <Link to="/register" className="link-ink">
          Create an account
        </Link>
      </p>

      {apiError && (
        <div role="alert" className="mt-6 flex items-start gap-2 rounded-[3px] border border-error/40 bg-error/10 p-3 text-[13px] text-error">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{apiError}</span>
        </div>
      )}

      <form onSubmit={handleSubmit(onSubmit)} className="mt-7 grid gap-5" noValidate>
        <div className="grid gap-1.5">
          <label htmlFor="email" className="label-paper">
            Email
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden="true" />
            <input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="you@university.edu"
              aria-invalid={errors.email ? "true" : undefined}
              {...register("email")}
              className="input-paper h-11 pl-10 pr-3"
            />
          </div>
          {errors.email && (
            <p className="flex items-center gap-1.5 text-[12px] text-error">
              <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{errors.email.message}</span>
            </p>
          )}
        </div>

        <div className="grid gap-1.5">
          <label htmlFor="password" className="label-paper">
            Password
          </label>
          <div className="relative">
            <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden="true" />
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              placeholder="••••••"
              aria-invalid={errors.password ? "true" : undefined}
              {...register("password")}
              className="input-paper h-11 pl-10 pr-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide the password" : "Show the password"}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 grid place-items-center rounded-md text-text-muted hover:text-text-primary cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {errors.password && (
            <p className="flex items-center gap-1.5 text-[12px] text-error">
              <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{errors.password.message}</span>
            </p>
          )}
        </div>

        <button type="submit" disabled={isLoading} className="btn-ink w-full min-h-11 text-[14px] mt-1">
          {isLoading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>Signing in...</span>
            </>
          ) : (
            "Sign in"
          )}
        </button>
      </form>
    </div>
  );
};
