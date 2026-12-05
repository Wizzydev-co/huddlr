import { Link } from "react-router";

/** Full-page message with a way back home (room full, bad code, …). */
export default function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-text-muted">{children}</p>
      <Link to="/" className="mt-2 text-accent hover:text-accent-hover">
        Back to home
      </Link>
    </section>
  );
}
