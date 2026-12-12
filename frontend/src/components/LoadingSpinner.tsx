import Md3CircularProgress from "./ui/Md3CircularProgress";

function LoadingSpinner() {
  return (
    <div
      data-testid="loading-spinner"
      className="absolute inset-0 flex items-center justify-center bg-[var(--md-surface)]/80"
    >
      <Md3CircularProgress
        size={40}
        showTrack
        className="text-[var(--md-primary)]"
      />
    </div>
  );
}

export default LoadingSpinner;
