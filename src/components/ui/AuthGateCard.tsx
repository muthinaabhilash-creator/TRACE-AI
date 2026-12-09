interface AuthGateCardProps {
  title: string;
  description: string;
  onSignIn: () => void;
}

export function AuthGateCard({ title, description, onSignIn }: AuthGateCardProps) {
  return (
    <section className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-6 sm:p-8 text-center space-y-5">
        <h1 className="font-display text-2xl font-semibold text-white">{title}</h1>
        <p className="text-sm text-slate-400 max-w-md mx-auto leading-relaxed">{description}</p>
        <button
          type="button"
          onClick={onSignIn}
          className="px-5 py-2.5 text-sm font-semibold text-slate-950 bg-cyan-400 rounded-lg hover:bg-cyan-300 transition-colors min-h-[44px]"
        >
          Sign in with Google
        </button>
      </div>
    </section>
  );
}
