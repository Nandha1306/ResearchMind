import React, { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { postLoginDestination } from "../../utils/navigation";
import { Mail, Lock, User, Eye, EyeOff, AlertCircle, Loader2 } from "lucide-react";
import { useAuthStore } from "../../store/auth.store";
import { authApi } from "../../api/auth.api";
import { registerSchema } from "../../lib/validations/auth.schema";
import type { RegisterInput } from "../../lib/validations/auth.schema";
import { PasswordStrength } from "./PasswordStrength";

export const RegisterForm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { register: storeRegister } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const {
    register,
    handleSubmit,
    getValues,
    control,
    formState: { errors },
  } = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      name: "",
      email: "",
      password: "",
      confirmPassword: "",
    },
  });

  // useWatch, not watch(): it subscribes like a hook, so React Compiler can memoize the form.
  const passwordVal = useWatch({ control, name: "password" });

  const onSubmit = async (data: RegisterInput) => {
    setIsLoading(true);
    setApiError(null);
    try {
      const response = await authApi.register({
        name: data.name,
        email: data.email,
        password: data.password,
      });
      if (response.success && response.data) {
        // The session tokens arrived as httpOnly cookies; only the user is kept here.
        storeRegister(response.data.user);
        // Back to the protected page that required signing in, if any.
        navigate(postLoginDestination(location.state), { replace: true });
      } else {
        setApiError("Registration failed. Invalid response structure.");
      }
    } catch (err: any) {
      console.error("Authentication request failed:", err?.message);
      setApiError(
        err.response?.data?.message || err.message || "Registration failed. Please try again."
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="w-full">
      <h1 className="font-display text-[40px] leading-none text-text-primary">Create an account</h1>
      <p className="mt-3 text-[13.5px] text-text-secondary">
        Already have one?{" "}
        <Link to="/login" className="link-ink">
          Sign in
        </Link>
      </p>

      {apiError && (
        <div role="alert" className="mt-6 flex items-start gap-2 rounded-[3px] border border-error/40 bg-error/10 p-3 text-[13px] text-error">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{apiError}</span>
        </div>
      )}

      {/* Register Form */}
      <form onSubmit={handleSubmit(onSubmit)} className="mt-7 grid gap-5" noValidate>
        {/* Name Fields: First name & Last name split */}
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-1.5">
            <label htmlFor="firstName" className="label-paper">
              First name
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-3 flex items-center text-text-muted pointer-events-none" aria-hidden="true">
                <User className="w-4 h-4" />
              </span>
              <input
                id="firstName"
                type="text"
                placeholder="Arjun"
                required
                className="input-paper h-11 pl-10 pr-4"
                onChange={(e) => {
                  const currentName = getValues("name") || "";
                  const lastName = currentName.split(" ").slice(1).join(" ");
                  register("name").onChange({
                    target: {
                      name: "name",
                      value: `${e.target.value} ${lastName}`.trim(),
                    },
                  });
                }}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <label htmlFor="lastName" className="label-paper">
              Last name
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-3 flex items-center text-text-muted pointer-events-none" aria-hidden="true">
                <User className="w-4 h-4" />
              </span>
              <input
                id="lastName"
                type="text"
                placeholder="Kumar"
                className="input-paper h-11 pl-10 pr-4"
                onChange={(e) => {
                  const currentName = getValues("name") || "";
                  const firstName = currentName.split(" ")[0] || "";
                  register("name").onChange({
                    target: {
                      name: "name",
                      value: `${firstName} ${e.target.value}`.trim(),
                    },
                  });
                }}
              />
            </div>
          </div>
        </div>
        {errors.name && (
          <div className="flex items-center gap-1.5 text-[12px] text-error">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>{errors.name.message}</span>
          </div>
        )}

        {/* Email */}
        <div className="grid gap-1.5">
          <label htmlFor="email" className="label-paper">
            Email
          </label>
          <div className="relative">
            <span className="absolute inset-y-0 left-3 flex items-center text-text-muted pointer-events-none" aria-hidden="true">
              <Mail className="w-4 h-4" />
            </span>
            <input
              id="email"
              type="email"
              placeholder="you@university.edu"
              {...register("email")}
              aria-invalid={errors.email ? "true" : undefined}
              className="input-paper h-11 pl-10 pr-4"
            />
          </div>
          {errors.email && (
            <div className="flex items-center gap-1.5 text-[12px] text-error">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{errors.email.message}</span>
            </div>
          )}
        </div>

        {/* Password */}
        <div className="grid gap-1.5">
          <label htmlFor="password" className="label-paper">
            Password
          </label>
          <div className="relative">
            <span className="absolute inset-y-0 left-3 flex items-center text-text-muted pointer-events-none" aria-hidden="true">
              <Lock className="w-4 h-4" />
            </span>
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              placeholder="••••••••"
              {...register("password")}
              aria-invalid={errors.password ? "true" : undefined}
              className="input-paper h-11 pl-10 pr-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 grid place-items-center rounded-md text-text-muted hover:text-text-primary cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {/* Strength Meter */}
          <PasswordStrength password={passwordVal} />
          {errors.password && (
            <div className="flex items-center gap-1.5 text-[12px] text-error">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{errors.password.message}</span>
            </div>
          )}
        </div>

        {/* Confirm Password */}
        <div className="grid gap-1.5">
          <label htmlFor="confirmPassword" className="label-paper">
            Confirm password
          </label>
          <div className="relative">
            <span className="absolute inset-y-0 left-3 flex items-center text-text-muted pointer-events-none" aria-hidden="true">
              <Lock className="w-4 h-4" />
            </span>
            <input
              id="confirmPassword"
              type={showConfirmPassword ? "text" : "password"}
              placeholder="••••••••"
              {...register("confirmPassword")}
              aria-invalid={errors.confirmPassword ? "true" : undefined}
              className="input-paper h-11 pl-10 pr-10"
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 grid place-items-center rounded-md text-text-muted hover:text-text-primary cursor-pointer"
            >
              {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {errors.confirmPassword && (
            <div className="flex items-center gap-1.5 text-[12px] text-error">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{errors.confirmPassword.message}</span>
            </div>
          )}
        </div>

        <button type="submit" disabled={isLoading} className="btn-ink w-full min-h-11 text-[14px] mt-1">
          {isLoading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>Creating account...</span>
            </>
          ) : (
            "Create account"
          )}
        </button>
      </form>
    </div>
  );
};
