export function ViewSkeleton() {
  return (
    <section
      aria-label="Loading workspace section"
      className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6 animate-pulse"
    >
      <div className="space-y-2 max-w-xl">
        <div className="h-7 w-64 bg-slate-800 rounded" />
        <div className="h-4 w-96 max-w-full bg-slate-800/70 rounded" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {[1, 2, 3].map((n) => (
          <div
            key={n}
            className="h-44 bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-3"
          >
            <div className="h-3 w-24 bg-slate-800 rounded" />
            <div className="h-5 w-3/4 bg-slate-800 rounded" />
            <div className="h-3 w-full bg-slate-800/70 rounded" />
            <div className="h-3 w-2/3 bg-slate-800/70 rounded" />
          </div>
        ))}
      </div>
    </section>
  );
}
