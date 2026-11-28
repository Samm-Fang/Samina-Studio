function LoadingSpinner() {
  return (
    <div
      data-testid="loading-spinner"
      className="absolute inset-0 flex items-center justify-center bg-slate-950"
    >
      <div className="relative flex items-center justify-center p-4">
        <div className="relative flex h-16 w-16 items-center justify-center">
          <div className="absolute inset-0 rounded-full border border-[var(--md-pink-accent)]/35" />
          <div className="absolute inset-0 rounded-full border-t-2 border-r-2 border-[var(--md-primary)] rotate-45 opacity-80 animate-glow-spin" />
          <div className="h-3 w-3 rounded-full bg-[var(--md-primary)]" />
        </div>
      </div>
    </div>
  );
}

export default LoadingSpinner;
