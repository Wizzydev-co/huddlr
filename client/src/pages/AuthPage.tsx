import { useId, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";

/** Only follow same-site paths after logging in, never another site. */
function safeNext(value: string | null): string {
  return value && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

type Field = "name" | "email" | "password";

/** Sign-up and log-in share one form. */
export default function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const id = useId();

  const [values, setValues] = useState<Record<Field, string>>({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={next} replace />;

  const isSignup = mode === "signup";
  const set = (field: Field) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setValues((v) => ({ ...v, [field]: e.target.value }));
    setFieldErrors((f) => ({ ...f, [field]: undefined }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      if (isSignup) await register(values.name, values.email, values.password);
      else await login(values.email, values.password);
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors);
      } else {
        setError("Something went wrong. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const fields: { field: Field; label: string; type: string; autoComplete: string; hint?: string }[] = [
    ...(isSignup ? [{ field: "name" as const, label: "Name", type: "text", autoComplete: "name" }] : []),
    { field: "email", label: "Email", type: "email", autoComplete: "email" },
    {
      field: "password",
      label: "Password",
      type: "password",
      autoComplete: isSignup ? "new-password" : "current-password",
      hint: isSignup ? "At least 8 characters." : undefined,
    },
  ];
  const otherLink = `${isSignup ? "/login" : "/signup"}${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`;

  return (
    <section className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-6 py-10">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{isSignup ? "Create your account" : "Log in"}</h1>
        <p className="mt-1 text-sm text-text-muted">
          {isSignup ? "You need an account to start meetings. Guests can join with a link." : "Welcome back."}
        </p>
      </div>

      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {error && (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
            {error}
          </p>
        )}
        {fields.map(({ field, label, type, autoComplete, hint }) => {
          const inputId = `${id}-${field}`;
          const message = fieldErrors[field];
          const describedBy = message ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
          return (
            <div key={field} className="flex flex-col gap-1.5">
              <label htmlFor={inputId} className="text-sm text-text-muted">
                {label}
              </label>
              <input
                id={inputId}
                name={field}
                type={type}
                value={values[field]}
                onChange={set(field)}
                autoComplete={autoComplete}
                required
                maxLength={field === "name" ? 40 : undefined}
                aria-invalid={message ? true : undefined}
                aria-describedby={describedBy}
                className="rounded-lg border border-border bg-surface-overlay px-3 py-2 outline-none placeholder:text-text-muted/60 focus:border-accent aria-invalid:border-danger"
              />
              {message ? (
                <p id={`${inputId}-error`} className="text-sm text-danger">
                  {message}
                </p>
              ) : (
                hint && (
                  <p id={`${inputId}-hint`} className="text-xs text-text-muted">
                    {hint}
                  </p>
                )
              )}
            </div>
          );
        })}
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-accent px-4 py-2.5 font-medium text-surface transition hover:bg-accent-hover disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? (isSignup ? "Creating account…" : "Logging in…") : isSignup ? "Sign up" : "Log in"}
        </button>
      </form>

      <p className="text-sm text-text-muted">
        {isSignup ? "Already have an account? " : "New to Huddlr? "}
        <Link to={otherLink} className="text-accent hover:text-accent-hover">
          {isSignup ? "Log in" : "Create an account"}
        </Link>
      </p>
    </section>
  );
}
